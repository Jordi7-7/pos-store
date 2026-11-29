import { Money } from '../../../../../common/domain/money';
import { DashboardMetricsDto } from './dashboard-metrics.read-model';
import { PaymentMethodType } from '../../../../sales/domain/enums/payment-method-type.enum';
import { comparePaymentTotals, readPaymentSnapshot } from '../../../../sales/domain/services/payment-method-rules';

/** Postgres devuelve numeric/bigint como texto; los agregados vacíos llegan como null. */
type Numeric = string | number | null | undefined;

export interface TodaySalesRow {
  totalSales: Numeric;
  itemsCount: Numeric;
}

export interface TodayRefundsRow {
  totalRefunded: Numeric;
  refundedItemsCount: Numeric;
  refundsCount: Numeric;
}

export interface PaymentMethodRow {
  paymentMethod: string;
  paymentMethodName: string | null;
  paymentMethodType: PaymentMethodType | null;
  amount: Numeric;
}

export interface TopProductRow {
  variantId: string;
  productName: string;
  sku: string;
  imageUrl: string | null;
  quantitySold: Numeric;
}

export interface LowStockRow {
  variantId: string;
  productName: string;
  sku: string;
  stock: Numeric;
}

export interface SoldYesterdayRow {
  variantId: string;
  productName: string;
  sku: string;
  currentStock: Numeric;
}

export interface WeekDayRow {
  /** Día ISO de la semana: 1 = lunes … 7 = domingo. */
  dayOfWeek: Numeric;
  total: Numeric;
}

const WEEK_DAY_LABELS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'] as const;

function toNumber(value: Numeric): number {
  return Number(value || 0);
}

function toMoney(value: Numeric): Money {
  return Money.of(toNumber(value));
}

function percentage(part: Money, whole: Money): number {
  return whole.isPositive() ? Math.round((part.toNumber() / whole.toNumber()) * 100) : 0;
}

export function buildToday(sales: TodaySalesRow | undefined, refunds: TodayRefundsRow | undefined): DashboardMetricsDto['today'] {
  const gross = toMoney(sales?.totalSales);
  const refunded = toMoney(refunds?.totalRefunded);
  const net = gross.minus(refunded);

  const itemsCount = toNumber(sales?.itemsCount);
  const refundedItems = toNumber(refunds?.refundedItemsCount);

  return {
    totalSales: gross.toNumber(),
    itemsCount,
    netSales: net.isNegative() ? 0 : net.toNumber(),
    netItemsCount: Math.max(0, itemsCount - refundedItems),
    refunds: {
      totalRefunded: refunded.toNumber(),
      itemsCount: refundedItems,
      count: toNumber(refunds?.refundsCount),
    },
  };
}

export function buildPaymentMethods(rows: readonly PaymentMethodRow[]): DashboardMetricsDto['paymentMethods'] {
  const methods = new Map<string, { name: string; type: PaymentMethodType; amount: Money }>();
  for (const row of rows) {
    const method = readPaymentSnapshot(row);
    const current = methods.get(method.paymentMethod) ?? { name: method.paymentMethodName, type: method.paymentMethodType, amount: Money.ZERO };
    methods.set(method.paymentMethod, { ...current, amount: current.amount.plus(toMoney(row.amount)) });
  }

  const all = [...methods.values()];
  const total = Money.sum(all.map((method) => method.amount));
  // Un método puede quedar en negativo (se devolvió por él más de lo cobrado): el reparto es sobre lo que sí entró
  const collected = Money.sum(all.map((method) => method.amount).filter((amount) => amount.isPositive()));
  const share = (amount: Money): number => (amount.isPositive() ? percentage(amount, collected) : 0);
  const ofType = (type: PaymentMethodType) => {
    const amount = Money.sum(all.filter((method) => method.type === type).map((method) => method.amount));
    return { amount: amount.toNumber(), percentage: share(amount) };
  };

  return {
    total: total.toNumber(),
    cash: ofType(PaymentMethodType.CASH),
    card: ofType(PaymentMethodType.CARD),
    methods: [...methods.entries()]
      .map(([code, method]) => ({ code, name: method.name, type: method.type, amount: method.amount.toNumber(), percentage: share(method.amount) }))
      .sort(comparePaymentTotals),
  };
}

export function buildWeekSummary(
  currentWeek: readonly WeekDayRow[],
  previousWeekTotal: Numeric,
): DashboardMetricsDto['weekSummary'] {
  const totalByDay = new Map<number, Money>();
  for (const row of currentWeek) {
    totalByDay.set(toNumber(row.dayOfWeek), toMoney(row.total));
  }

  const notNegative = (amount: Money): Money => (amount.isNegative() ? Money.ZERO : amount);
  // Un día con más devuelto que vendido se dibuja en 0, pero sigue restando del total de la semana
  const dailyBreakdown = WEEK_DAY_LABELS.map((label, index) => ({
    dayKey: String(index + 1),
    label,
    total: notNegative(totalByDay.get(index + 1) ?? Money.ZERO).toNumber(),
  }));

  const currentTotal = notNegative(Money.sum([...totalByDay.values()]));
  const previousTotal = toMoney(previousWeekTotal);

  let changePercentage = 0;
  if (previousTotal.isPositive()) {
    changePercentage = Math.round(((currentTotal.toNumber() - previousTotal.toNumber()) / previousTotal.toNumber()) * 100);
  } else if (currentTotal.isPositive()) {
    changePercentage = 100;
  }

  return { totalWeek: currentTotal.toNumber(), changePercentage, dailyBreakdown };
}

function publicImageUrl(url: string | null, publicBaseUrl: string): string | null {
  if (!url) return null;
  return url.startsWith('http') ? url : `${publicBaseUrl}/${url}`;
}

export function buildTopProducts(rows: readonly TopProductRow[], publicBaseUrl: string): DashboardMetricsDto['topProducts'] {
  return rows.map((row) => ({
    variantId: row.variantId,
    productName: row.productName,
    sku: row.sku,
    imageUrl: publicImageUrl(row.imageUrl, publicBaseUrl),
    quantitySold: toNumber(row.quantitySold),
  }));
}

export function buildLowStockProducts(rows: readonly LowStockRow[]): DashboardMetricsDto['lowStockProducts'] {
  return rows.map((row) => ({
    variantId: row.variantId,
    productName: row.productName,
    sku: row.sku,
    stock: toNumber(row.stock),
  }));
}

export function buildYesterdaySoldProducts(rows: readonly SoldYesterdayRow[]): DashboardMetricsDto['yesterdaySoldProducts'] {
  return rows.map((row) => ({
    variantId: row.variantId,
    productName: row.productName,
    sku: row.sku,
    currentStock: toNumber(row.currentStock),
  }));
}
