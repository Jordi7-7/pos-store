import type { RefundRequest } from '../../../domain/services/refund-plan';

export type RefundItemInput = RefundRequest;

export class ProcessRefundCommand {
  constructor(
    public readonly tenantId: string,
    public readonly userId: string | null,
    public readonly branchId: string,
    public readonly saleId: string,
    public readonly cashSessionId: string,
    public readonly reason: string,
    public readonly items: RefundItemInput[],
    /** Código del método con el que se devuelve el dinero; sin él, efectivo. */
    public readonly paymentMethod?: string,
    /** Identificador de este intento: un reintento con el mismo valor no devuelve otra vez. */
    public readonly clientRequestId?: string,
  ) {}
}
