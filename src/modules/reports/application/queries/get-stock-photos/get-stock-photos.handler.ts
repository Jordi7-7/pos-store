import { IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { EntityManager } from 'typeorm';
import { GetStockPhotosQuery, StockPhotoFilters } from './get-stock-photos.query';
import { StockPhoto, StockPhotoBranchQuantity, StockPhotoPage, StockPhotoProduct } from '../../read-models/stock-photos';
import { compareVariants, matchesPhotoFilter, matchesStockFilter, PhotoPresenceFilter, StockPhotoFilter, VariantOption } from '../../../domain/stock-photos';
import { addQuantities } from '../../../../../common/domain/quantity';
import { containsPattern } from '../../../../../common/utils/like';
import { SqlParams } from '../../../../../common/utils/sql-params';
import { toPublicUrl } from '../../../../../common/storage/public-url';
import { RedisService } from '../../../../../common/redis/redis.service';
import { assertUserCanAccessBranch } from '../../../../../common/security/branch-access.helper';

/** Fila de variante tal como la devuelve Postgres: numeric llega como texto. */
interface VariantRow {
  variantId: string;
  sku: string;
  salePrice: string;
  quantity: string;
  productId: string;
  productName: string;
  baseSku: string | null;
  categoryName: string | null;
}

interface PhotoRow {
  ownerId: string;
  id: string;
  key: string;
}

interface MatchedVariant extends VariantRow {
  stock: number;
  photo: StockPhoto | null;
}

/**
 * Inventario con fotos: las variantes que cumplen los filtros, agrupadas por producto. Los filtros se aplican a cada
 * variante (así «agotados» dice qué talla falta) y la página recorta productos enteros, nunca los parte.
 */
@QueryHandler(GetStockPhotosQuery)
export class GetStockPhotosHandler implements IQueryHandler<GetStockPhotosQuery> {
  constructor(
    private readonly entityManager: EntityManager,
    private readonly redisService: RedisService,
  ) {}

  async execute(query: GetStockPhotosQuery): Promise<StockPhotoPage> {
    const { tenantId, filters, page, limit, userId, isOwner } = query;

    await assertUserCanAccessBranch(this.entityManager, this.redisService, {
      userId,
      isOwner,
      branchId: filters.branchId,
      actionDescription: 'consultar el inventario con fotos',
    });

    const matched = await this.loadMatchedVariants(tenantId, filters);
    const productIds = [...new Set(matched.map((variant) => variant.productId))];
    const pageIds = new Set(page && limit ? productIds.slice((page - 1) * limit, page * limit) : productIds);
    const pageVariants = matched.filter((variant) => pageIds.has(variant.productId));
    const pageVariantIds = pageVariants.map((variant) => variant.variantId);

    const [attributes, branchQuantities, branches] = await Promise.all([
      this.loadAttributes(pageVariantIds),
      filters.branchId ? new Map<string, StockPhotoBranchQuantity[]>() : this.loadBranchQuantities(pageVariantIds),
      filters.branchId ? [] : this.loadBranches(tenantId),
    ]);

    const products = new Map<string, StockPhotoProduct>();
    for (const row of pageVariants) {
      const product = products.get(row.productId) ?? {
        productId: row.productId,
        name: row.productName,
        baseSku: row.baseSku,
        categoryName: row.categoryName,
        variants: [],
      };
      product.variants.push({
        variantId: row.variantId,
        sku: row.sku,
        attributes: attributes.get(row.variantId) ?? [],
        quantity: row.stock,
        salePrice: Number(row.salePrice),
        photo: row.photo,
        branches: branchQuantities.get(row.variantId) ?? [],
      });
      products.set(row.productId, product);
    }
    for (const product of products.values()) product.variants.sort(compareVariants);

    return {
      data: [...products.values()],
      meta: {
        total: productIds.length,
        page: page || 1,
        limit: limit || productIds.length,
        totalPages: limit ? Math.ceil(productIds.length / limit) : 1,
        totalVariants: matched.length,
        totalQuantity: matched.reduce((sum, variant) => addQuantities(sum, variant.stock), 0),
        branches,
      },
    };
  }

  /** Variantes que cumplen todos los filtros, ordenadas por nombre de producto. */
  private async loadMatchedVariants(tenantId: string, filters: StockPhotoFilters): Promise<MatchedVariant[]> {
    const params = new SqlParams();
    const tenant = params.add(tenantId);
    const stockWhere = filters.branchId ? `WHERE branch_id = ${params.add(filters.branchId)}` : '';
    const conditions = [`v.tenant_id = ${tenant}`, 'v.deleted_at IS NULL'];

    if (filters.categoryIds?.length) conditions.push(`p.category_id = ANY(${params.add(filters.categoryIds)}::uuid[])`);
    if (filters.search?.trim()) {
      const term = params.add(containsPattern(filters.search));
      conditions.push(`(p.name ILIKE ${term} OR p.base_sku ILIKE ${term} OR v.sku ILIKE ${term} OR v.barcode ILIKE ${term})`);
    }

    const rows = await this.entityManager.query<VariantRow[]>(
      `
      SELECT v.id AS "variantId",
             v.sku,
             v.sale_price AS "salePrice",
             COALESCE(stock.quantity, 0) AS "quantity",
             p.id AS "productId",
             p.name AS "productName",
             p.base_sku AS "baseSku",
             c.name AS "categoryName"
      FROM product_variants v
      INNER JOIN products p ON p.id = v.product_id AND p.tenant_id = ${tenant} AND p.deleted_at IS NULL
      LEFT JOIN categories c ON c.id = p.category_id AND c.tenant_id = ${tenant} AND c.deleted_at IS NULL
      LEFT JOIN (
        SELECT variant_id, SUM(quantity) AS quantity
        FROM product_stocks
        ${stockWhere}
        GROUP BY variant_id
      ) stock ON stock.variant_id = v.id
      WHERE ${conditions.join(' AND ')}
      ORDER BY p.name ASC, p.id ASC, v.sku ASC
      `,
      params.values,
    );

    const filter = filters.stockFilter ?? StockPhotoFilter.ALL;
    const inStockFilter = rows.filter((row) => matchesStockFilter(Number(row.quantity), filter, filters.lowStockMax));
    const photos = await this.loadPhotos(tenantId, inStockFilter);

    const photoFilter = filters.photoFilter ?? PhotoPresenceFilter.ALL;
    return inStockFilter
      .map((row) => ({ ...row, stock: Number(row.quantity), photo: photos.get(row.variantId) ?? null }))
      .filter((variant) => matchesPhotoFilter(variant.photo !== null, photoFilter));
  }

  /**
   * La foto de cada variante: la propia y, si no tiene, la del producto. Nunca la de otra variante, para no mostrar un
   * color que no es. Con varias, la más antigua (siempre la misma).
   */
  private async loadPhotos(tenantId: string, variants: VariantRow[]): Promise<Map<string, StockPhoto>> {
    if (variants.length === 0) return new Map();
    const firstPhotos = (mapping: 'product_variant_image_mappings' | 'product_image_mappings', ownerColumn: 'product_variant_id' | 'product_id', ids: string[]) =>
      this.entityManager.query<PhotoRow[]>(
        `
        SELECT DISTINCT ON (m.${ownerColumn}) m.${ownerColumn} AS "ownerId", i.id, i.url AS "key"
        FROM ${mapping} m
        INNER JOIN product_images i ON i.id = m.product_image_id AND i.deleted_at IS NULL AND i.tenant_id = $2
        WHERE m.${ownerColumn} = ANY($1::uuid[])
        ORDER BY m.${ownerColumn}, i.created_at, i.id
        `,
        [ids, tenantId],
      );

    const [ofVariants, ofProducts] = await Promise.all([
      firstPhotos('product_variant_image_mappings', 'product_variant_id', variants.map((variant) => variant.variantId)),
      firstPhotos('product_image_mappings', 'product_id', [...new Set(variants.map((variant) => variant.productId))]),
    ]);
    const toPhoto = (row: PhotoRow): [string, StockPhoto] => [row.ownerId, { id: row.id, url: toPublicUrl(row.key) }];
    const byVariant = new Map(ofVariants.map(toPhoto));
    const byProduct = new Map(ofProducts.map(toPhoto));

    const result = new Map<string, StockPhoto>();
    for (const variant of variants) {
      const photo = byVariant.get(variant.variantId) ?? byProduct.get(variant.productId);
      if (photo) result.set(variant.variantId, photo);
    }
    return result;
  }

  /** Opciones de cada variante (Color, Talla…), ordenadas por el nombre del atributo. */
  private async loadAttributes(variantIds: string[]): Promise<Map<string, VariantOption[]>> {
    if (variantIds.length === 0) return new Map();
    const rows = await this.entityManager.query<Array<{ variantId: string; name: string; value: string; sortOrder: number }>>(
      `
      SELECT m.variant_id AS "variantId", a.name, av.value, av.sort_order AS "sortOrder"
      FROM variant_attribute_values m
      INNER JOIN attribute_values av ON av.id = m.attribute_value_id
      INNER JOIN attributes a ON a.id = av.attribute_id
      WHERE m.variant_id = ANY($1::uuid[])
      ORDER BY a.name, av.sort_order, av.value
      `,
      [variantIds],
    );
    const result = new Map<string, VariantOption[]>();
    for (const { variantId, name, value, sortOrder } of rows) {
      result.set(variantId, [...(result.get(variantId) ?? []), { name, value, sortOrder }]);
    }
    return result;
  }

  private async loadBranchQuantities(variantIds: string[]): Promise<Map<string, StockPhotoBranchQuantity[]>> {
    if (variantIds.length === 0) return new Map();
    const rows = await this.entityManager.query<Array<{ variantId: string; branchId: string; quantity: string }>>(
      `
      SELECT variant_id AS "variantId", branch_id AS "branchId", SUM(quantity) AS quantity
      FROM product_stocks
      WHERE variant_id = ANY($1::uuid[])
      GROUP BY variant_id, branch_id
      `,
      [variantIds],
    );
    const result = new Map<string, StockPhotoBranchQuantity[]>();
    for (const { variantId, branchId, quantity } of rows) {
      result.set(variantId, [...(result.get(variantId) ?? []), { branchId, quantity: Number(quantity) }]);
    }
    return result;
  }

  private loadBranches(tenantId: string): Promise<Array<{ id: string; name: string }>> {
    return this.entityManager.query<Array<{ id: string; name: string }>>(
      `SELECT id, name FROM branches WHERE tenant_id = $1 AND deleted_at IS NULL ORDER BY code ASC, name ASC`,
      [tenantId],
    );
  }
}
