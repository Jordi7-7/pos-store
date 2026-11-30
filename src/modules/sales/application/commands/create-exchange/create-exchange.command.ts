import type { ExchangeContent } from '../../services/exchange-planning';

export interface ExchangeDetails extends Omit<ExchangeContent, 'tenantId'> {
  branchId: string;
  cashSessionId: string;
  /** La diferencia que se le mostró al cliente: si el servidor calcula otra, no se registra nada. */
  expectedDifference: number;
  /** Identificador de este intento: un reintento con el mismo valor responde con el cambio ya hecho. */
  clientRequestId: string;
  reason?: string;
  /** Por dónde entra o sale la diferencia; sin indicarlo, efectivo. */
  paymentMethod?: string;
  referenceNumber?: string;
}

export class CreateExchangeCommand {
  constructor(
    public readonly tenantId: string,
    public readonly userId: string,
    public readonly exchange: ExchangeDetails,
  ) {}
}
