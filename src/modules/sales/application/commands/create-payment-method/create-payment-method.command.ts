import { PaymentMethodType } from '../../../domain/enums/payment-method-type.enum';

export class CreatePaymentMethodCommand {
  constructor(
    public readonly tenantId: string,
    public readonly name: string,
    public readonly type: PaymentMethodType,
    public readonly requiresReference: boolean,
  ) {}
}
