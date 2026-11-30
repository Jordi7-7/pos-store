import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { SqlParams } from '../../../../../common/utils/sql-params';
import { SaleStatus } from '../../../../../common/enums/sale-status.enum';
import { DateRange } from './dashboard-periods';
import {
  LowStockRow,
  PaymentMethodRow,
  SoldYesterdayRow,
  TodayExchangesRow,
  TodayRefundsRow,
  TodaySalesRow,
  TopProductRow,
  WeekDayRow,
} from './dashboard-summary';

export interface DashboardScope {
  tenantId: string;
  /** Sucursales que agrega el panel: `null` = todas las de la tienda; una lista = solo esas (vacía = ninguna). */
  branchIds: readonly string[] | null;
}

const TOP_PRODUCTS_LIMIT = 5;
const LOW_STOCK_THRESHOLD = 5;
const LIST_LIMIT = 50;

/**
 * Consultas de lectura del panel. Cada método es un SQL independiente; todo valor (tenant,
 * sucursal, fechas, zona horaria) se enlaza como parámetro.
 */
@Injectable()
export class DashboardReadQueries {
  constructor(private readonly entityManager: EntityManager) {}

  /** Marcadores compartidos por una consulta: tenant, sucursal opcional y la ventana de estado. */
  private scoped(scope: DashboardScope) {
    const params = new SqlParams();
    const tenant = params.add(scope.tenantId);
    const branches = scope.branchIds ? params.add([...scope.branchIds]) : null;
    const branchFilter = (alias: string): string => (branches ? `AND ${alias}.branch_id = ANY(${branches}::uuid[])` : '');
    return { params, tenant, branchFilter };
  }

  /**
   * Ventas brutas del rango y unidades vendidas: todas, también las que luego se devolvieron. Lo devuelto se resta
   * aparte (`refundsInRange`); excluir aquí las devueltas por completo lo descontaría dos veces del neto.
   */
  async salesInRange(scope: DashboardScope, range: DateRange): Promise<TodaySalesRow | undefined> {
    const { params, tenant, branchFilter } = this.scoped(scope);
    const from = params.add(range.from);
    const to = params.add(range.to);

    const rows = await this.entityManager.query<TodaySalesRow[]>(
      `
      SELECT
        COALESCE(SUM(s.total), 0) AS "totalSales",
        COALESCE((
          SELECT SUM(si.quantity)
          FROM sale_items si
          INNER JOIN sales s2 ON s2.id = si.sale_id
          WHERE s2.tenant_id = ${tenant}
            ${branchFilter('s2')}
            AND s2.created_at BETWEEN ${from} AND ${to}
        ), 0) AS "itemsCount"
      FROM sales s
      WHERE s.tenant_id = ${tenant}
        ${branchFilter('s')}
        AND s.created_at BETWEEN ${from} AND ${to}
      `,
      params.values,
    );
    return rows[0];
  }

  /** Total devuelto, unidades devueltas y número de devoluciones del rango. */
  async refundsInRange(scope: DashboardScope, range: DateRange): Promise<TodayRefundsRow | undefined> {
    const { params, tenant, branchFilter } = this.scoped(scope);
    const from = params.add(range.from);
    const to = params.add(range.to);

    const rows = await this.entityManager.query<TodayRefundsRow[]>(
      `
      SELECT
        COALESCE(SUM(r.total_refunded), 0) AS "totalRefunded",
        COALESCE((
          SELECT SUM(ri.quantity)
          FROM refund_items ri
          INNER JOIN refunds r2 ON r2.id = ri.refund_id
          WHERE r2.tenant_id = ${tenant}
            ${branchFilter('r2')}
            AND r2.created_at BETWEEN ${from} AND ${to}
        ), 0) AS "refundedItemsCount",
        COUNT(r.id) AS "refundsCount"
      FROM refunds r
      WHERE r.tenant_id = ${tenant}
        ${branchFilter('r')}
        AND r.created_at BETWEEN ${from} AND ${to}
      `,
      params.values,
    );
    return rows[0];
  }

  /** Los cambios de prenda del rango: cuántos, cuánto se devolvió y vendió en ellos y cuántas prendas entraron. */
  async exchangesInRange(scope: DashboardScope, range: DateRange): Promise<TodayExchangesRow | undefined> {
    const { params, tenant, branchFilter } = this.scoped(scope);
    const from = params.add(range.from);
    const to = params.add(range.to);

    const rows = await this.entityManager.query<TodayExchangesRow[]>(
      `
      SELECT
        COUNT(e.id) AS "exchangesCount",
        COALESCE(SUM(r.total_refunded), 0) AS "refunded",
        COALESCE(SUM(s.total), 0) AS "sold",
        COALESCE(SUM(LEAST(r.total_refunded, s.total)), 0) AS "covered",
        COALESCE(SUM(items.quantity), 0) AS "returnedItemsCount"
      FROM exchanges e
      INNER JOIN refunds r ON r.id = e.refund_id
      INNER JOIN sales s ON s.id = e.new_sale_id
      CROSS JOIN LATERAL (SELECT SUM(ri.quantity) AS quantity FROM refund_items ri WHERE ri.refund_id = r.id) items
      WHERE e.tenant_id = ${tenant}
        ${branchFilter('e')}
        AND e.created_at BETWEEN ${from} AND ${to}
      `,
      params.values,
    );
    return rows[0];
  }

  /**
   * Dinero neto por método en el rango: lo cobrado en las ventas del rango menos lo devuelto en el rango por ese método.
   * Una devolución cuenta el día en que se hace, así que lo de un día anterior no cambia.
   */
  paymentsInRange(scope: DashboardScope, range: DateRange): Promise<PaymentMethodRow[]> {
    const { params, tenant, branchFilter } = this.scoped(scope);
    const from = params.add(range.from);
    const to = params.add(range.to);

    return this.entityManager.query<PaymentMethodRow[]>(
      `
      SELECT
        movement.payment_method AS "paymentMethod",
        -- El nombre y el tipo del movimiento más reciente: un método renombrado sale una sola vez
        (ARRAY_AGG(movement.payment_method_name ORDER BY movement.created_at DESC))[1] AS "paymentMethodName",
        (ARRAY_AGG(movement.payment_method_type ORDER BY movement.created_at DESC))[1] AS "paymentMethodType",
        COALESCE(SUM(movement.amount), 0) AS "amount"
      FROM (
        SELECT sp.payment_method, sp.payment_method_name, sp.payment_method_type, sp.amount, s.created_at
        FROM sale_payments sp
        INNER JOIN sales s ON s.id = sp.sale_id
        WHERE s.tenant_id = ${tenant}
          ${branchFilter('s')}
          AND s.created_at BETWEEN ${from} AND ${to}
        UNION ALL
        -- Sin método: devolución de una versión anterior, que salía en efectivo
        SELECT COALESCE(r.payment_method, 'EFECTIVO'), r.payment_method_name, r.payment_method_type, -r.total_refunded, r.created_at
        FROM refunds r
        WHERE r.tenant_id = ${tenant}
          ${branchFilter('r')}
          AND r.created_at BETWEEN ${from} AND ${to}
      ) movement
      GROUP BY movement.payment_method
      `,
      params.values,
    );
  }

  /** Variantes más vendidas desde la fecha indicada, descontando lo devuelto o cambiado, con su primera imagen. */
  topProducts(scope: DashboardScope, since: Date): Promise<TopProductRow[]> {
    const { params, tenant, branchFilter } = this.scoped(scope);
    const from = params.add(since);

    return this.entityManager.query<TopProductRow[]>(
      `
      WITH top_variants AS (
        SELECT
          si.variant_id,
          SUM(si.quantity - si.refunded_quantity) AS "quantitySold"
        FROM sale_items si
        INNER JOIN sales s ON s.id = si.sale_id
        WHERE s.tenant_id = ${tenant}
          ${branchFilter('s')}
          AND s.created_at >= ${from}
        GROUP BY si.variant_id
        HAVING SUM(si.quantity - si.refunded_quantity) > 0
        ORDER BY "quantitySold" DESC
        LIMIT ${TOP_PRODUCTS_LIMIT}
      )
      SELECT
        tv.variant_id AS "variantId",
        COALESCE(p.name, '') AS "productName",
        pv.sku AS "sku",
        pi.url AS "imageUrl",
        tv."quantitySold"
      FROM top_variants tv
      INNER JOIN product_variants pv ON pv.id = tv.variant_id
      INNER JOIN products p ON p.id = pv.product_id
      LEFT JOIN LATERAL (
        SELECT pim.url
        FROM product_image_mappings pimap
        INNER JOIN product_images pim ON pim.id = pimap.product_image_id
        WHERE pimap.product_id = p.id
        LIMIT 1
      ) pi ON true
      ORDER BY tv."quantitySold" DESC
      `,
      params.values,
    );
  }

  /** Variantes con poco stock que tuvieron actividad (alta o lote) desde la fecha indicada. */
  lowStockProducts(scope: DashboardScope, activeSince: Date): Promise<LowStockRow[]> {
    const { params, tenant, branchFilter } = this.scoped(scope);
    const since = params.add(activeSince);

    return this.entityManager.query<LowStockRow[]>(
      `
      SELECT
        pv.id AS "variantId",
        p.name AS "productName",
        pv.sku AS "sku",
        COALESCE(SUM(ps.quantity), 0) AS "stock"
      FROM product_variants pv
      INNER JOIN products p ON p.id = pv.product_id AND p.deleted_at IS NULL
      LEFT JOIN product_stocks ps ON ps.variant_id = pv.id ${branchFilter('ps')}
      WHERE pv.tenant_id = ${tenant}
        AND pv.deleted_at IS NULL
        AND (
          pv.created_at >= ${since}
          OR EXISTS (
            SELECT 1 FROM product_batches pb
            WHERE pb.variant_id = pv.id
              AND pb.created_at >= ${since}
              ${branchFilter('pb')}
          )
        )
      GROUP BY pv.id, p.name, pv.sku
      HAVING COALESCE(SUM(ps.quantity), 0) <= ${LOW_STOCK_THRESHOLD}
      ORDER BY "stock" ASC
      LIMIT ${LIST_LIMIT}
      `,
      params.values,
    );
  }

  /** Variantes vendidas en el rango con su stock actual. */
  soldInRangeWithStock(scope: DashboardScope, range: DateRange): Promise<SoldYesterdayRow[]> {
    const { params, tenant, branchFilter } = this.scoped(scope);
    const refunded = params.add(SaleStatus.REFUNDED);
    const from = params.add(range.from);
    const to = params.add(range.to);

    return this.entityManager.query<SoldYesterdayRow[]>(
      `
      WITH sold AS (
        SELECT DISTINCT si.variant_id
        FROM sale_items si
        INNER JOIN sales s ON s.id = si.sale_id
        WHERE s.tenant_id = ${tenant}
          ${branchFilter('s')}
          AND s.status != ${refunded}
          AND s.created_at BETWEEN ${from} AND ${to}
        LIMIT ${LIST_LIMIT}
      )
      SELECT
        pv.id AS "variantId",
        p.name AS "productName",
        pv.sku AS "sku",
        COALESCE(SUM(ps.quantity), 0) AS "currentStock"
      FROM sold
      INNER JOIN product_variants pv ON pv.id = sold.variant_id
      INNER JOIN products p ON p.id = pv.product_id
      LEFT JOIN product_stocks ps ON ps.variant_id = pv.id ${branchFilter('ps')}
      GROUP BY pv.id, p.name, pv.sku
      ORDER BY p.name ASC
      `,
      params.values,
    );
  }

  /** Venta neta por día de la semana (en la zona horaria de la tienda): lo vendido ese día menos lo devuelto ese día. */
  dailySales(scope: DashboardScope, range: DateRange, timezone: string): Promise<WeekDayRow[]> {
    const { params, tenant, branchFilter } = this.scoped(scope);
    const movements = this.netMovements(tenant, branchFilter, params.add(range.from), params.add(range.to));
    const zone = params.add(timezone);

    return this.entityManager.query<WeekDayRow[]>(
      `
      SELECT
        TO_CHAR(movement.created_at AT TIME ZONE ${zone}, 'ID') AS "dayOfWeek",
        COALESCE(SUM(movement.amount), 0) AS "total"
      FROM (${movements}) movement
      GROUP BY "dayOfWeek"
      ORDER BY "dayOfWeek" ASC
      `,
      params.values,
    );
  }

  /** Venta neta del rango: lo vendido menos lo devuelto dentro de él. */
  async salesTotalInRange(scope: DashboardScope, range: DateRange): Promise<string> {
    const { params, tenant, branchFilter } = this.scoped(scope);
    const movements = this.netMovements(tenant, branchFilter, params.add(range.from), params.add(range.to));

    const rows = await this.entityManager.query<Array<{ total: string }>>(
      `SELECT COALESCE(SUM(movement.amount), 0) AS "total" FROM (${movements}) movement`,
      params.values,
    );
    return rows[0]?.total ?? '0';
  }

  /**
   * Las ventas del rango en positivo y las devoluciones del rango en negativo, cada una con su propia fecha: devolver hoy
   * una venta de otro día resta hoy y deja aquel día como estaba. Todos los argumentos son marcadores de parámetros.
   */
  private netMovements(tenant: string, branchFilter: (alias: string) => string, from: string, to: string): string {
    return `
      SELECT s.created_at, s.total AS amount
      FROM sales s
      WHERE s.tenant_id = ${tenant}
        ${branchFilter('s')}
        AND s.created_at BETWEEN ${from} AND ${to}
      UNION ALL
      SELECT r.created_at, -r.total_refunded
      FROM refunds r
      WHERE r.tenant_id = ${tenant}
        ${branchFilter('r')}
        AND r.created_at BETWEEN ${from} AND ${to}
    `;
  }
}
