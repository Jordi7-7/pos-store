import { DataSource } from 'typeorm';
import { Branch } from '../../src/modules/branches/domain/entities/branch.entity';
import type { S3Service } from '../../src/modules/media/services/s3.service';
import { Category } from '../../src/modules/products/domain/entities/category.entity';
import { GetProductPhotoHandler } from '../../src/modules/reports/application/queries/get-product-photo/get-product-photo.handler';
import { GetProductPhotoQuery } from '../../src/modules/reports/application/queries/get-product-photo/get-product-photo.query';
import { GetStockPhotosHandler } from '../../src/modules/reports/application/queries/get-stock-photos/get-stock-photos.handler';
import { GetStockPhotosQuery, StockPhotoFilters } from '../../src/modules/reports/application/queries/get-stock-photos/get-stock-photos.query';
import { PhotoPresenceFilter, StockPhotoFilter } from '../../src/modules/reports/domain/stock-photos';
import { User } from '../../src/modules/users/domain/entities/user.entity';
import { redisStub, seedTenant, SeededTenant, startTestDatabase, TestDatabase } from './support/integration-database';

/** Inventario con fotos con los handlers reales sobre Postgres. */
describe('Reportes: inventario con fotos', () => {
  let database: TestDatabase;
  let db: DataSource;
  let shop: SeededTenant;
  let other: SeededTenant;
  let northBranchId: string;
  let cashierId: string;
  let shirtsId: string;
  const ids: Record<string, string> = {};

  const insert = async (sql: string, params: unknown[]): Promise<string> => (await db.query<Array<{ id: string }>>(`${sql} RETURNING id`, params))[0].id;
  const product = (tenantId: string, name: string, categoryId: string | null = null) =>
    insert(`INSERT INTO products (tenant_id, name, description, category_id) VALUES ($1, $2, '', $3)`, [tenantId, name, categoryId]);
  const variant = (tenantId: string, productId: string, sku: string, salePrice = 10) =>
    insert(`INSERT INTO product_variants (tenant_id, product_id, sku, barcode, purchase_price, sale_price) VALUES ($1, $2, $3, $3, 4, $4)`, [tenantId, productId, sku, salePrice]);
  const stock = (variantId: string, quantity: number, branchId = shop.branchId) =>
    db.query(`INSERT INTO product_stocks (branch_id, variant_id, quantity) VALUES ($1, $2, $3)`, [branchId, variantId, quantity]);
  const image = (tenantId: string, key: string, createdAt = '2026-01-01') =>
    insert(`INSERT INTO product_images (tenant_id, url, created_at) VALUES ($1, $2, $3)`, [tenantId, key, createdAt]);
  const productImage = (productId: string, imageId: string) => db.query(`INSERT INTO product_image_mappings (product_id, product_image_id) VALUES ($1, $2)`, [productId, imageId]);
  const variantImage = (variantId: string, imageId: string) =>
    db.query(`INSERT INTO product_variant_image_mappings (product_variant_id, product_image_id) VALUES ($1, $2)`, [variantId, imageId]);

  const report = (filters: StockPhotoFilters = {}, args: Partial<{ page: number; limit: number; userId: string; isOwner: boolean; tenantId: string }> = {}) =>
    new GetStockPhotosHandler(db.manager, redisStub).execute(
      new GetStockPhotosQuery(args.tenantId ?? shop.tenantId, filters, args.page, args.limit, args.userId ?? shop.ownerId, args.isOwner ?? true),
    );
  const skus = async (filters: StockPhotoFilters = {}) => (await report(filters)).data.flatMap((row) => row.variants.map((item) => item.sku));

  beforeAll(async () => {
    database = await startTestDatabase('stock_photos');
    db = database.db;
    shop = await seedTenant(db, 'fotos');
    other = await seedTenant(db, 'fotos-ajena');
    northBranchId = (await db.getRepository(Branch).save(db.getRepository(Branch).create({ tenantId: shop.tenantId, name: 'Norte', address: 'x', code: 2 }))).id;
    cashierId = (await db.getRepository(User).save(db.getRepository(User).create({ tenantId: shop.tenantId, name: 'Cajero', username: 'cajero-fotos', password: 'x', isOwner: false }))).id;
    await db.query(`INSERT INTO user_branches (user_id, branch_id) VALUES ($1, $2)`, [cashierId, shop.branchId]);
    shirtsId = (await db.getRepository(Category).save(db.getRepository(Category).create({ tenantId: shop.tenantId, name: 'Polos' }))).id;

    // Polo con dos opciones, foto del producto y una foto propia en una variante
    ids.polo = await product(shop.tenantId, 'Polo', shirtsId);
    const sizeId = await insert(`INSERT INTO attributes (tenant_id, name) VALUES ($1, 'Talla')`, [shop.tenantId]);
    for (const [value, order, quantity] of [['L', 3, 0], ['S', 1, 5], ['M', 2, 2]] as const) {
      const variantId = await variant(shop.tenantId, ids.polo, `POLO-${value}`, 25);
      const valueId = await insert(`INSERT INTO attribute_values (attribute_id, value, sort_order) VALUES ($1, $2, $3)`, [sizeId, value, order]);
      await db.query(`INSERT INTO variant_attribute_values (variant_id, attribute_value_id) VALUES ($1, $2)`, [variantId, valueId]);
      await stock(variantId, quantity);
      ids[`polo${value}`] = variantId;
    }
    await stock(ids.poloS, 4, northBranchId);
    ids.productPhoto = await image(shop.tenantId, 'fotos/polo.jpg');
    await productImage(ids.polo, ids.productPhoto);
    ids.laterPhoto = await image(shop.tenantId, 'fotos/polo-2.jpg', '2026-02-01');
    await productImage(ids.polo, ids.laterPhoto);
    ids.variantPhoto = await image(shop.tenantId, 'fotos/polo-m.jpg');
    await variantImage(ids.poloM, ids.variantPhoto);

    // Gorra sin categoría, sin existencias registradas y con foto solo en una de sus variantes
    ids.cap = await product(shop.tenantId, 'Gorra');
    ids.capRed = await variant(shop.tenantId, ids.cap, 'GORRA-ROJA');
    ids.capBlue = await variant(shop.tenantId, ids.cap, 'GORRA-AZUL');
    await variantImage(ids.capRed, await image(shop.tenantId, 'fotos/gorra-roja.jpg'));

    const deletedProduct = await product(shop.tenantId, 'Borrado');
    await variant(shop.tenantId, deletedProduct, 'BORRADO-1');
    await db.query(`UPDATE products SET deleted_at = now() WHERE id = $1`, [deletedProduct]);
    const deletedVariant = await variant(shop.tenantId, ids.cap, 'GORRA-VIEJA');
    await db.query(`UPDATE product_variants SET deleted_at = now() WHERE id = $1`, [deletedVariant]);

    const foreign = await product(other.tenantId, 'Polo ajeno');
    await variant(other.tenantId, foreign, 'AJENO-1');
    ids.foreignPhoto = await image(other.tenantId, 'ajena/foto.jpg');
    await productImage(foreign, ids.foreignPhoto);
  }, 60000);

  afterAll(async () => {
    await database?.destroy();
  });

  it('agrupa por producto, con las opciones en su orden y sin borrados ni datos de otra tienda', async () => {
    const result = await report();
    expect(result.data.map((row) => row.name)).toEqual(['Gorra', 'Polo']);
    expect(result.data[1].variants.map((item) => item.sku)).toEqual(['POLO-S', 'POLO-M', 'POLO-L']);
    expect(result.data[1]).toMatchObject({ categoryName: 'Polos', variants: [{ attributes: [{ name: 'Talla', value: 'S' }], salePrice: 25 }, {}, {}] });
    expect(result.data[0].variants.map((item) => item.sku)).toEqual(['GORRA-AZUL', 'GORRA-ROJA']);
    expect(result.meta).toMatchObject({ total: 2, totalVariants: 5, totalQuantity: 11 });
  });

  it('nunca incluye el costo', async () => {
    expect(JSON.stringify(await report())).not.toMatch(/cost|purchase/i);
  });

  it('usa la foto propia, si no la del producto (la más antigua), y nunca la de otra variante', async () => {
    const [cap, polo] = (await report()).data;
    expect(polo.variants.map((item) => item.photo?.id)).toEqual([ids.productPhoto, ids.variantPhoto, ids.productPhoto]);
    expect(cap.variants.find((item) => item.sku === 'GORRA-AZUL')?.photo).toBeNull();
    expect(await skus({ photoFilter: PhotoPresenceFilter.WITHOUT })).toEqual(['GORRA-AZUL']);
  });

  it('«solo con foto» deja las que tienen foto propia o del producto, y los totales cuentan solo esas', async () => {
    const result = await report({ photoFilter: PhotoPresenceFilter.WITH });
    expect(result.data.flatMap((row) => row.variants.map((item) => item.sku))).toEqual(['GORRA-ROJA', 'POLO-S', 'POLO-M', 'POLO-L']);
    expect(result.meta).toMatchObject({ total: 2, totalVariants: 4 });
  });

  it('sin sucursal suma todas y detalla cada una; con sucursal solo la suya', async () => {
    const all = await report();
    const small = all.data[1].variants[0];
    expect(small.quantity).toBe(9);
    expect([...small.branches].sort((a, b) => a.quantity - b.quantity)).toEqual([
      { branchId: northBranchId, quantity: 4 },
      { branchId: shop.branchId, quantity: 5 },
    ]);
    expect(all.meta.branches.map((branch) => branch.name)).toEqual(['Matriz', 'Norte']);

    const north = await report({ branchId: northBranchId });
    expect(north.data[1].variants.map((item) => item.quantity)).toEqual([4, 0, 0]);
    expect(north.data[1].variants[0].branches).toEqual([]);
    expect(north.meta).toMatchObject({ totalQuantity: 4, branches: [] });
  });

  it('filtra cada variante por existencias', async () => {
    expect(await skus({ stockFilter: StockPhotoFilter.AVAILABLE })).toEqual(['POLO-S', 'POLO-M']);
    expect(await skus({ stockFilter: StockPhotoFilter.OUT })).toEqual(['GORRA-AZUL', 'GORRA-ROJA', 'POLO-L']);
    expect(await skus({ stockFilter: StockPhotoFilter.LOW, lowStockMax: 2 })).toEqual(['GORRA-AZUL', 'GORRA-ROJA', 'POLO-M', 'POLO-L']);
  });

  it('filtra por categoría y por texto (nombre o SKU), sin interpretar comodines', async () => {
    expect(await skus({ categoryIds: [shirtsId] })).toEqual(['POLO-S', 'POLO-M', 'POLO-L']);
    expect(await skus({ search: 'gorra-ro' })).toEqual(['GORRA-ROJA']);
    expect(await skus({ search: 'polo' })).toHaveLength(3);
    expect(await skus({ search: '%' })).toEqual([]);
  });

  it('pagina productos enteros y los totales cubren todo lo filtrado', async () => {
    const second = await report({}, { page: 2, limit: 1 });
    expect(second.data.map((row) => row.name)).toEqual(['Polo']);
    expect(second.data[0].variants).toHaveLength(3);
    expect(second.meta).toMatchObject({ total: 2, page: 2, limit: 1, totalPages: 2, totalVariants: 5, totalQuantity: 11 });
  });

  it('un usuario que no es propietario debe indicar una sucursal suya', async () => {
    await expect(report({}, { userId: cashierId, isOwner: false })).rejects.toMatchObject({ code: 'BRANCH_REQUIRED' });
    await expect(report({ branchId: northBranchId }, { userId: cashierId, isOwner: false })).rejects.toMatchObject({ code: 'BRANCH_ACCESS_DENIED' });
    await expect(report({ branchId: shop.branchId }, { userId: cashierId, isOwner: false })).resolves.toMatchObject({ meta: { total: 2 } });
  });

  describe('descarga de una foto', () => {
    const file = { body: new Uint8Array([1, 2, 3]), contentType: 'image/jpeg' };
    const getFile = jest.fn((key: string) => Promise.resolve(key === 'fotos/polo.jpg' ? file : null));
    const photo = (imageId: string, tenantId = shop.tenantId) =>
      new GetProductPhotoHandler(db.manager, { getFile } as unknown as S3Service).execute(new GetProductPhotoQuery(tenantId, imageId));

    beforeEach(() => getFile.mockClear());

    it('entrega el archivo guardado bajo la clave de la foto', async () => {
      await expect(photo(ids.productPhoto)).resolves.toEqual(file);
      expect(getFile).toHaveBeenCalledWith('fotos/polo.jpg');
    });

    it('no entrega fotos de otra tienda y ni siquiera las pide al almacenamiento', async () => {
      await expect(photo(ids.foreignPhoto)).rejects.toMatchObject({ code: 'MEDIA_NOT_FOUND' });
      expect(getFile).not.toHaveBeenCalled();
    });

    it('si el archivo ya no está o la dirección es externa, responde que no existe', async () => {
      await expect(photo(ids.laterPhoto)).rejects.toMatchObject({ code: 'MEDIA_NOT_FOUND' });
      const external = await image(shop.tenantId, 'https://otro-sitio.example/foto.jpg');
      getFile.mockClear();
      await expect(photo(external)).rejects.toMatchObject({ code: 'MEDIA_NOT_FOUND' });
      expect(getFile).not.toHaveBeenCalled();
    });
  });
});
