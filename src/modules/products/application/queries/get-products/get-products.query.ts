import { StockStatus } from '../../../domain/enums/stock-status.enum';
import { ProductSearchField } from '../../../domain/enums/product-search-field.enum';
import { ProductSearchMatch } from '../../../domain/enums/product-search-match.enum';

export class GetProductsQuery {
  constructor(
    public readonly tenantId: string,
    public readonly page?: number,
    public readonly limit?: number,
    public readonly search?: string,
    public readonly productType?: string,
    public readonly branchId?: string,
    public readonly stockStatus?: StockStatus,
    /** En qué campo se busca `search`; sin valor, en todos (nombre, SKU y código de barras). */
    public readonly searchField?: ProductSearchField,
    /** Cómo coincide `search`: contiene (por defecto), empieza por o exacto. */
    public readonly searchMatch?: ProductSearchMatch,
    /** Solo los productos de esa categoría (de la tienda: el filtro por `tenantId` deja fuera las ajenas). */
    public readonly categoryId?: string,
  ) {}
}

