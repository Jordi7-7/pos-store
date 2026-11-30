import { EntityManager, FindOptionsWhere } from 'typeorm';
import { Exchange } from '../../domain/entities/exchange.entity';
import { ExchangeReceipt, toExchangeReceipt } from '../read-models/exchange-receipt';

async function findReceipts(manager: EntityManager, where: FindOptionsWhere<Exchange> | FindOptionsWhere<Exchange>[]): Promise<ExchangeReceipt[]> {
  const exchanges = await manager.getRepository(Exchange).find({
    where,
    // Es historial: se muestra también lo que luego se borró
    withDeleted: true,
    relations: {
      branch: true,
      user: true,
      originalSale: true,
      refund: { items: { variant: { product: true } } },
      newSale: { customer: true, items: { variant: { product: true } } },
    },
    order: { createdAt: 'ASC' },
  });
  return exchanges.map(toExchangeReceipt);
}

/** El comprobante de un cambio recién registrado o reintentado. */
export async function loadExchangeReceipt(manager: EntityManager, tenantId: string, exchangeId: string): Promise<ExchangeReceipt> {
  const [receipt] = await findReceipts(manager, { id: exchangeId, tenantId });
  return receipt;
}

/** Los cambios en los que aparece una venta: el que la creó y los que devolvieron prendas de ella. */
export function findSaleExchanges(manager: EntityManager, tenantId: string, saleId: string): Promise<ExchangeReceipt[]> {
  return findReceipts(manager, [
    { tenantId, originalSaleId: saleId },
    { tenantId, newSaleId: saleId },
  ]);
}
