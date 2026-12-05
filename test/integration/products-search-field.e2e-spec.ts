import { DataSource } from 'typeorm';
import { GetProductsHandler } from '../../src/modules/products/application/queries/get-products/get-products.handler';
import { GetProductsQuery } from '../../src/modules/products/application/queries/get-products/get-products.query';
import { ProductSearchField } from '../../src/modules/products/domain/enums/product-search-field.enum';
import { ProductSearchMatch } from '../../src/modules/products/domain/enums/product-search-match.enum';
import { Category } from '../../src/modules/products/domain/entities/category.entity';
import { ProductVariant } from '../../src/modules/products/domain/entities/product-variant.entity';
import { Product } from '../../src/modules/products/domain/entities/product.entity';
import { seedTenant, seedVariant, SeededTenant, startTestDatabase, TestDatabase } from './support/integration-database';

/**
 * Buscador y filtros del listado de productos: el campo donde se busca (el mismo texto puede estar en el nombre de un producto,
 * en el SKU de otro y en el código de barras de un tercero), cómo coincide (contiene, empieza por, exacto) y la categoría.
 */
describe('Listado de productos: campo de búsqueda, coincidencia y categoría', () => {
  let database: TestDatabase;
  let db: DataSource;
  let shop: SeededTenant;
  let blusas: string;
  let foreignCategory: string;

  const productWith = async (name: string, baseSku: string | null, variants: Array<{ sku: string; barcode: string }>, categoryId: string | null = null) => {
    const product = await db.getRepository(Product).save(db.getRepository(Product).create({ tenantId: shop.tenantId, name, description: name, baseSku, categoryId }));
    for (const variant of variants) {
      await db.getRepository(ProductVariant).save(
        db.getRepository(ProductVariant).create({ productId: product.id, tenantId: shop.tenantId, ...variant, purchasePrice: 4, salePrice: 10 }),
      );
    }
  };

  const names = async (search: string | undefined, field?: ProductSearchField, match?: ProductSearchMatch, categoryId?: string) => {
    const result = await new GetProductsHandler(db.manager).execute(
      new GetProductsQuery(shop.tenantId, 1, 50, search, undefined, undefined, undefined, field, match, categoryId),
    );
    return result.data.map((p) => p.name).sort();
  };

  beforeAll(async () => {
    database = await startTestDatabase('search-field');
    db = database.db;
    shop = await seedTenant(db, 'buscar');
    const other = await seedTenant(db, 'buscar-ajena');
    const category = (tenantId: string, name: string) => db.getRepository(Category).save(db.getRepository(Category).create({ tenantId, name }));
    blusas = (await category(shop.tenantId, 'Blusas')).id;
    foreignCategory = (await category(other.tenantId, 'Blusas')).id;

    await productWith('BLUSA ROSA 77', null, [{ sku: 'B100', barcode: '7501000' }], blusas); // «77» en el nombre
    await productWith('FALDA LISA', null, [{ sku: 'F77', barcode: '7502000' }]); // «77» en el SKU
    await productWith('VESTIDO CORTO', null, [{ sku: 'V200', barcode: '7700123' }]); // «77» en el código de barras
    await productWith('CONJUNTO', 'C77', [{ sku: 'C77-M', barcode: '7503000' }]); // «77» en el SKU base y de la variante
    // SKU que se parecen: buscar «001» por contenido trae los tres; empezando por, dos; exacto, uno
    await productWith('PANTALON UNO', null, [{ sku: '001', barcode: 'P001' }]);
    await productWith('PANTALON MIL UNO', null, [{ sku: '1001', barcode: 'P1001' }]);
    await productWith('BLUSA DIEZ', null, [{ sku: '0010', barcode: 'P0010' }], blusas);
    await seedVariant(db, other.tenantId, 'AJENO77'); // de otra tienda: nunca aparece
    await seedVariant(db, other.tenantId, '001');
  }, 60000);

  afterAll(async () => {
    await database?.destroy();
  });

  it('sin elegir campo (o «todo») busca en nombre, SKU y código de barras, como antes', async () => {
    const all = ['BLUSA ROSA 77', 'CONJUNTO', 'FALDA LISA', 'VESTIDO CORTO'];
    expect(await names('77')).toEqual(all);
    expect(await names('77', ProductSearchField.ALL)).toEqual(all);
  });

  it('solo nombre: no trae lo que coincide por SKU o código de barras', async () => {
    expect(await names('77', ProductSearchField.NAME)).toEqual(['BLUSA ROSA 77']);
  });

  it('solo SKU: el de la variante y el base; no el nombre ni el código de barras', async () => {
    expect(await names('77', ProductSearchField.SKU)).toEqual(['CONJUNTO', 'FALDA LISA']);
  });

  it('solo código de barras: no trae lo que coincide por nombre o SKU', async () => {
    expect(await names('77', ProductSearchField.BARCODE)).toEqual(['VESTIDO CORTO']);
  });

  it('sin distinguir mayúsculas y con los comodines del usuario neutralizados', async () => {
    expect(await names('falda', ProductSearchField.NAME)).toEqual(['FALDA LISA']);
    expect(await names('%', ProductSearchField.SKU)).toEqual([]);
  });

  describe('coincidencia', () => {
    it('contiene (por defecto): «001» trae también 1001 y 0010', async () => {
      expect(await names('001', ProductSearchField.SKU)).toEqual(['BLUSA DIEZ', 'PANTALON MIL UNO', 'PANTALON UNO']);
      expect(await names('001', ProductSearchField.SKU, ProductSearchMatch.CONTAINS)).toEqual(['BLUSA DIEZ', 'PANTALON MIL UNO', 'PANTALON UNO']);
    });

    it('empieza por: «001» trae 001 y 0010, no 1001', async () => {
      expect(await names('001', ProductSearchField.SKU, ProductSearchMatch.STARTS_WITH)).toEqual(['BLUSA DIEZ', 'PANTALON UNO']);
    });

    it('exacta: solo el 001 de esta tienda', async () => {
      expect(await names('001', ProductSearchField.SKU, ProductSearchMatch.EXACT)).toEqual(['PANTALON UNO']);
    });

    it('exacta sin distinguir mayúsculas y sin que los comodines del usuario coincidan con todo', async () => {
      expect(await names('pantalon uno', ProductSearchField.NAME, ProductSearchMatch.EXACT)).toEqual(['PANTALON UNO']);
      expect(await names('%', ProductSearchField.ALL, ProductSearchMatch.EXACT)).toEqual([]);
      expect(await names('_01', ProductSearchField.SKU, ProductSearchMatch.STARTS_WITH)).toEqual([]);
    });

    it('exacta en «todo»: el texto entero en cualquiera de los campos', async () => {
      expect(await names('p1001', undefined, ProductSearchMatch.EXACT)).toEqual(['PANTALON MIL UNO']);
    });
  });

  describe('categoría', () => {
    it('solo los productos de esa categoría', async () => {
      expect(await names(undefined, undefined, undefined, blusas)).toEqual(['BLUSA DIEZ', 'BLUSA ROSA 77']);
    });

    it('se combina con la búsqueda', async () => {
      expect(await names('001', ProductSearchField.SKU, ProductSearchMatch.CONTAINS, blusas)).toEqual(['BLUSA DIEZ']);
    });

    it('una categoría de otra tienda no trae nada', async () => {
      expect(await names(undefined, undefined, undefined, foreignCategory)).toEqual([]);
    });
  });
});
