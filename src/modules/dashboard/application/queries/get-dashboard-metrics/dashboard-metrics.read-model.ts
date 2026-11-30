import { PaymentMethodType } from '../../../../sales/domain/enums/payment-method-type.enum';

export interface DashboardMetricsDto {
  today: {
    totalSales: number;
    itemsCount: number;
    netSales: number;
    netItemsCount: number;
    refunds: {
      totalRefunded: number;
      itemsCount: number;
      count: number;
    };
    /** Cambios de prenda, aparte de las devoluciones: prendas cambiadas y dinero que entró o salió por ellos. */
    exchanges: {
      count: number;
      itemsCount: number;
      charged: number;
      returned: number;
    };
  };
  paymentMethods: {
    total: number;
    cash: { amount: number; percentage: number };
    card: { amount: number; percentage: number };
    methods: Array<{ code: string; name: string; type: PaymentMethodType; amount: number; percentage: number }>;
  };
  topProducts: Array<{
    variantId: string;
    productName: string;
    sku: string;
    imageUrl: string | null;
    quantitySold: number;
  }>;
  lowStockProducts: Array<{
    variantId: string;
    productName: string;
    sku: string;
    stock: number;
  }>;
  yesterdaySoldProducts: Array<{
    variantId: string;
    productName: string;
    sku: string;
    currentStock: number;
  }>;
  weekSummary: {
    totalWeek: number;
    changePercentage: number;
    dailyBreakdown: Array<{
      dayKey: string;
      label: string;
      total: number;
    }>;
  };
}
