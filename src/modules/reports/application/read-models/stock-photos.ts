import { VariantOption } from '../../domain/stock-photos';

export interface StockPhoto {
  id: string;
  url: string;
}

export interface StockPhotoBranchQuantity {
  branchId: string;
  quantity: number;
}

export interface StockPhotoVariant {
  variantId: string;
  sku: string;
  attributes: VariantOption[];
  quantity: number;
  salePrice: number;
  photo: StockPhoto | null;
  /** Detalle por sucursal; solo cuando se consultan todas. */
  branches: StockPhotoBranchQuantity[];
}

export interface StockPhotoProduct {
  productId: string;
  name: string;
  baseSku: string | null;
  categoryName: string | null;
  variants: StockPhotoVariant[];
}

export interface StockPhotoPage {
  data: StockPhotoProduct[];
  meta: {
    /** Productos que cumplen los filtros (la paginación es por producto). */
    total: number;
    page: number;
    limit: number;
    totalPages: number;
    /** Totales de TODO lo filtrado, no solo de la página. */
    totalVariants: number;
    totalQuantity: number;
    /** Sucursales de la tienda; vacío cuando se consulta una sola. */
    branches: Array<{ id: string; name: string }>;
  };
}
