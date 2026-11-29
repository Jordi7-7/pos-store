import { TenantPaymentMethod } from '../../domain/entities/tenant-payment-method.entity';
import { PaymentMethodType } from '../../domain/enums/payment-method-type.enum';

export interface PaymentMethodResponse {
  id: string;
  code: string;
  name: string;
  type: PaymentMethodType;
  requiresReference: boolean;
  isActive: boolean;
  sortOrder: number;
}

export const toPaymentMethodResponse = (method: TenantPaymentMethod): PaymentMethodResponse => ({
  id: method.id,
  code: method.code,
  name: method.name,
  type: method.type,
  requiresReference: method.requiresReference,
  isActive: method.isActive,
  sortOrder: method.sortOrder,
});
