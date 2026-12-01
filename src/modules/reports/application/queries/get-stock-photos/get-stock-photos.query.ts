import { PhotoPresenceFilter, StockPhotoFilter } from '../../../domain/stock-photos';

export interface StockPhotoFilters {
  branchId?: string;
  categoryIds?: string[];
  search?: string;
  stockFilter?: StockPhotoFilter;
  lowStockMax?: number;
  photoFilter?: PhotoPresenceFilter;
}

export class GetStockPhotosQuery {
  constructor(
    public readonly tenantId: string,
    public readonly filters: StockPhotoFilters,
    /** Sin `page` y `limit` llegan todos los productos (para exportar). */
    public readonly page: number | undefined,
    public readonly limit: number | undefined,
    public readonly userId: string,
    public readonly isOwner: boolean,
  ) {}
}
