import type { ExchangeContent } from '../../services/exchange-planning';

export class QuoteExchangeQuery {
  constructor(
    public readonly tenantId: string,
    public readonly userId: string,
    public readonly isOwner: boolean,
    public readonly branchId: string,
    public readonly content: Omit<ExchangeContent, 'tenantId'>,
  ) {}
}
