import { IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { EntityManager } from 'typeorm';
import { PaymentMethodResponse, toPaymentMethodResponse } from '../../read-models/payment-method';
import { listPaymentMethods } from '../../services/payment-methods';
import { GetPaymentMethodsQuery } from './get-payment-methods.query';

/** Todos los métodos de la tienda, también los desactivados: la pantalla de cobro muestra solo los activos. */
@QueryHandler(GetPaymentMethodsQuery)
export class GetPaymentMethodsHandler implements IQueryHandler<GetPaymentMethodsQuery> {
  constructor(private readonly entityManager: EntityManager) {}

  async execute(query: GetPaymentMethodsQuery): Promise<PaymentMethodResponse[]> {
    return (await listPaymentMethods(this.entityManager, query.tenantId)).map(toPaymentMethodResponse);
  }
}
