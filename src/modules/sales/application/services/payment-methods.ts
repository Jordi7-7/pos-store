import { EntityManager } from 'typeorm';
import { TenantPaymentMethod } from '../../domain/entities/tenant-payment-method.entity';
import { DEFAULT_PAYMENT_METHODS } from '../../domain/services/payment-method-rules';

/** Crea efectivo y tarjeta si la tienda no los tiene. Se puede llamar las veces que haga falta, también a la vez. */
export async function ensureDefaultPaymentMethods(manager: EntityManager, tenantId: string): Promise<void> {
  await manager
    .getRepository(TenantPaymentMethod)
    .createQueryBuilder()
    .insert()
    .values(DEFAULT_PAYMENT_METHODS.map((method) => ({ ...method, tenantId })))
    .orIgnore()
    .execute();
}

/** Los métodos de la tienda en el orden en que se muestran. */
export async function listPaymentMethods(manager: EntityManager, tenantId: string): Promise<TenantPaymentMethod[]> {
  const find = () => manager.getRepository(TenantPaymentMethod).find({ where: { tenantId }, order: { sortOrder: 'ASC', createdAt: 'ASC', id: 'ASC' } });
  const methods = await find();
  const complete = DEFAULT_PAYMENT_METHODS.every((required) => methods.some((method) => method.code === required.code));
  if (complete) return methods;
  // Tiendas creadas por una versión anterior después de la migración
  await ensureDefaultPaymentMethods(manager, tenantId);
  return find();
}

export async function paymentMethodsByCode(manager: EntityManager, tenantId: string): Promise<Map<string, TenantPaymentMethod>> {
  return new Map((await listPaymentMethods(manager, tenantId)).map((method) => [method.code, method]));
}
