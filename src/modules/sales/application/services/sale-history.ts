import { EntityManager } from 'typeorm';
import { SaleUnits, saleUnits } from '../../domain/services/sale-units';
import { SqlParams } from '../../../../common/utils/sql-params';

/** Lo que cuentan de una venta los cambios y devoluciones: qué pasó con sus prendas y si nació de un cambio. */
export interface SaleHistory {
  units: SaleUnits;
  fromExchange: boolean;
}

interface HistoryRow {
  saleId: string;
  sold: string;
  refunded: string;
  exchanged: string;
  fromExchange: boolean;
}

const UNTOUCHED: SaleHistory = { units: { sold: 0, exchanged: 0, returned: 0 }, fromExchange: false };

/** La historia de varias ventas en una sola consulta; devuelve cómo preguntar por cada una. */
export async function loadSaleHistories(manager: EntityManager, tenantId: string, saleIds: readonly string[]): Promise<(saleId: string) => SaleHistory> {
  if (saleIds.length === 0) return () => UNTOUCHED;

  const params = new SqlParams();
  const rows = await manager.query<HistoryRow[]>(
    `
    SELECT
      s.id AS "saleId", items.sold, items.refunded, COALESCE(exchanged.quantity, 0) AS "exchanged",
      EXISTS (SELECT 1 FROM exchanges e WHERE e.new_sale_id = s.id) AS "fromExchange"
    FROM sales s
    CROSS JOIN LATERAL (
      SELECT COALESCE(SUM(i.quantity), 0) AS sold, COALESCE(SUM(i.refunded_quantity), 0) AS refunded
      FROM sale_items i WHERE i.sale_id = s.id
    ) items
    CROSS JOIN LATERAL (
      SELECT SUM(ri.quantity) AS quantity
      FROM exchanges e INNER JOIN refund_items ri ON ri.refund_id = e.refund_id
      WHERE e.original_sale_id = s.id
    ) exchanged
    WHERE s.tenant_id = ${params.add(tenantId)} AND s.id = ANY(${params.add([...saleIds])}::uuid[])
    `,
    params.values,
  );

  const histories = new Map<string, SaleHistory>(
    rows.map((row) => [
      row.saleId,
      { units: saleUnits({ sold: Number(row.sold), refunded: Number(row.refunded), exchanged: Number(row.exchanged) }), fromExchange: row.fromExchange },
    ]),
  );
  return (saleId) => histories.get(saleId) ?? UNTOUCHED;
}
