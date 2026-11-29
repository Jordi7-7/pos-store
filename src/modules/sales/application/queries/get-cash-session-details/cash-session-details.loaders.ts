import { EntityManager, FindOptionsRelations, FindOptionsSelect } from 'typeorm';
import { SqlParams } from '../../../../../common/utils/sql-params';
import { Expense } from '../../../domain/entities/expense.entity';
import { Refund } from '../../../domain/entities/refund.entity';
import { PaymentMethodType } from '../../../domain/enums/payment-method-type.enum';

/** Una venta del turno con lo que muestra el arqueo. Los importes ya son números. */
export interface SessionSaleRecord {
  id: string;
  invoiceNumber: string | null;
  subtotal: number;
  total: number;
  discountAmount: number;
  itemsDiscountAmount: number;
  globalDiscountAmount: number;
  discountType: string | null;
  discountRate: number | null;
  status: string;
  createdAt: Date;
  customer: { id: string; name: string; identityNumber: string } | null;
  user: { id: string; name: string } | null;
  payments: SessionPaymentRecord[];
  items: SessionItemRecord[];
}

export interface SessionPaymentRecord {
  id: string;
  paymentMethod: string;
  paymentMethodName: string | null;
  paymentMethodType: PaymentMethodType | null;
  referenceNumber: string | null;
  amount: number;
}

export interface SessionItemRecord {
  id: string;
  variantId: string;
  quantity: number;
  price: number;
  subtotal: number;
  total: number;
  discountAmount: number;
  discountType: string | null;
  discountRate: number | null;
  globalDiscountAmount: number;
  variant: { id: string; sku: string; product: { id: string; name: string }; attributeValues: Array<{ id: string; value: string }> };
}

/** PostgreSQL entrega los `numeric` como texto. */
type Raw<T, Numbers extends keyof T> = Omit<T, Numbers> & Record<Numbers, string>;

type SaleRow = Raw<
  Omit<SessionSaleRecord, 'customer' | 'user' | 'payments' | 'items' | 'discountRate'>,
  'subtotal' | 'total' | 'discountAmount' | 'itemsDiscountAmount' | 'globalDiscountAmount'
> & {
  discountRate: string | null;
  customerId: string | null;
  customerName: string;
  customerIdentity: string;
  userId: string | null;
  userName: string;
};

type PaymentRow = Raw<SessionPaymentRecord, 'amount'> & { saleId: string };

type ItemRow = Raw<Omit<SessionItemRecord, 'variant' | 'discountRate'>, 'quantity' | 'price' | 'subtotal' | 'total' | 'discountAmount' | 'globalDiscountAmount'> & {
  discountRate: string | null;
  saleId: string;
  sku: string;
  productId: string;
  productName: string;
  attributeValues: Array<{ id: string; value: string }>;
};

const optionalNumber = (value: string | null): number | null => (value === null ? null : Number(value));

function groupBySale<Row extends { saleId: string }, T>(rows: readonly Row[], map: (row: Row) => T): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const list = grouped.get(row.saleId);
    if (list) list.push(map(row));
    else grouped.set(row.saleId, [map(row)]);
  }
  return grouped;
}

/**
 * Ventas del turno, las más recientes primero, con sus líneas y pagos: tres consultas, sea cual sea el número de ventas.
 * Es SQL directo porque armar estas entidades con TypeORM costaba decenas de veces más que consultarlas.
 * Líneas y pagos van sin ORDER BY a propósito: las de una venta comparten fecha y salen como se guardaron.
 * Es historial: se muestra también lo que luego se borró (venta, cliente, usuario, producto u opción).
 */
export async function loadSessionSales(manager: EntityManager, tenantId: string, sessionId: string): Promise<SessionSaleRecord[]> {
  const params = new SqlParams();
  const ofSession = `s.tenant_id = ${params.add(tenantId)} AND s.cash_session_id = ${params.add(sessionId)}`;

  const [sales, payments, items] = await Promise.all([
    manager.query<SaleRow[]>(
      `
      SELECT
        s.id, s.invoice_number AS "invoiceNumber", s.subtotal, s.total, s.discount_amount AS "discountAmount",
        s.items_discount_amount AS "itemsDiscountAmount", s.global_discount_amount AS "globalDiscountAmount",
        s.discount_type AS "discountType", s.discount_rate AS "discountRate", s.status, s.created_at AS "createdAt",
        c.id AS "customerId", c.name AS "customerName", c.identity_number AS "customerIdentity",
        u.id AS "userId", u.name AS "userName"
      FROM sales s
      LEFT JOIN customers c ON c.id = s.customer_id
      LEFT JOIN users u ON u.id = s.user_id
      WHERE ${ofSession}
      ORDER BY s.created_at DESC, s.id
      `,
      params.values,
    ),
    manager.query<PaymentRow[]>(
      `
      SELECT
        p.sale_id AS "saleId", p.id, p.payment_method AS "paymentMethod", p.payment_method_name AS "paymentMethodName",
        p.payment_method_type AS "paymentMethodType", p.reference_number AS "referenceNumber", p.amount
      FROM sale_payments p
      INNER JOIN sales s ON s.id = p.sale_id
      WHERE ${ofSession}
      `,
      params.values,
    ),
    manager.query<ItemRow[]>(
      `
      SELECT
        i.sale_id AS "saleId", i.id, i.variant_id AS "variantId", i.quantity, i.price, i.subtotal, i.total,
        i.discount_amount AS "discountAmount", i.discount_type AS "discountType", i.discount_rate AS "discountRate",
        i.global_discount_amount AS "globalDiscountAmount",
        v.sku, product.id AS "productId", product.name AS "productName", options.list AS "attributeValues"
      FROM sale_items i
      INNER JOIN sales s ON s.id = i.sale_id
      INNER JOIN product_variants v ON v.id = i.variant_id
      INNER JOIN products product ON product.id = v.product_id
      CROSS JOIN LATERAL (
        SELECT COALESCE(JSON_AGG(JSON_BUILD_OBJECT('id', av.id, 'value', av.value) ORDER BY a.name, av.value), '[]') AS list
        FROM variant_attribute_values vav
        INNER JOIN attribute_values av ON av.id = vav.attribute_value_id
        INNER JOIN attributes a ON a.id = av.attribute_id
        WHERE vav.variant_id = v.id
      ) options
      WHERE ${ofSession}
      `,
      params.values,
    ),
  ]);

  const paymentsBySale = groupBySale(payments, (row): SessionPaymentRecord => ({
    id: row.id,
    paymentMethod: row.paymentMethod,
    paymentMethodName: row.paymentMethodName,
    paymentMethodType: row.paymentMethodType,
    referenceNumber: row.referenceNumber,
    amount: Number(row.amount),
  }));
  const itemsBySale = groupBySale(items, (row): SessionItemRecord => ({
    id: row.id,
    variantId: row.variantId,
    variant: { id: row.variantId, sku: row.sku, product: { id: row.productId, name: row.productName }, attributeValues: row.attributeValues },
    quantity: Number(row.quantity),
    price: Number(row.price),
    discountType: row.discountType,
    discountRate: optionalNumber(row.discountRate),
    discountAmount: Number(row.discountAmount),
    globalDiscountAmount: Number(row.globalDiscountAmount),
    subtotal: Number(row.subtotal),
    total: Number(row.total),
  }));

  return sales.map((row) => ({
    id: row.id,
    invoiceNumber: row.invoiceNumber,
    subtotal: Number(row.subtotal),
    total: Number(row.total),
    discountAmount: Number(row.discountAmount),
    itemsDiscountAmount: Number(row.itemsDiscountAmount),
    globalDiscountAmount: Number(row.globalDiscountAmount),
    discountType: row.discountType,
    discountRate: optionalNumber(row.discountRate),
    status: row.status,
    createdAt: row.createdAt,
    customer: row.customerId ? { id: row.customerId, name: row.customerName, identityNumber: row.customerIdentity } : null,
    user: row.userId ? { id: row.userId, name: row.userName } : null,
    payments: paymentsBySale.get(row.id) ?? [],
    items: itemsBySale.get(row.id) ?? [],
  }));
}

export const EXPENSE_SELECT: FindOptionsSelect<Expense> = {
  id: true,
  description: true,
  amount: true,
  category: true,
  createdAt: true,
  user: { id: true, name: true },
};

export const EXPENSE_RELATIONS: FindOptionsRelations<Expense> = { user: true };

export const REFUND_SELECT: FindOptionsSelect<Refund> = {
  id: true,
  reason: true,
  totalRefunded: true,
  paymentMethod: true,
  paymentMethodName: true,
  paymentMethodType: true,
  createdAt: true,
  user: { id: true, name: true },
  sale: { id: true, invoiceNumber: true },
  items: {
    id: true,
    quantity: true,
    priceRefunded: true,
    variant: { id: true, sku: true, product: { id: true, name: true } },
  },
};

export const REFUND_RELATIONS: FindOptionsRelations<Refund> = {
  user: true,
  sale: true,
  items: { variant: { product: true } },
};
