import { IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { EntityManager } from 'typeorm';
import { QuoteExchangeQuery } from './quote-exchange.query';
import { ExchangePlan, planExchange } from '../../services/exchange-planning';
import { RedisService } from '../../../../../common/redis/redis.service';
import { assertUserCanAccessBranch } from '../../../../../common/security/branch-access.helper';

export type ExchangeQuote = Omit<ExchangePlan, 'originalSale'>;

/** Los importes de un cambio antes de confirmarlo, con las mismas reglas con las que se registrará. */
@QueryHandler(QuoteExchangeQuery)
export class QuoteExchangeHandler implements IQueryHandler<QuoteExchangeQuery> {
  constructor(
    private readonly entityManager: EntityManager,
    private readonly redisService: RedisService,
  ) {}

  async execute({ tenantId, userId, isOwner, branchId, content }: QuoteExchangeQuery): Promise<ExchangeQuote> {
    await assertUserCanAccessBranch(this.entityManager, this.redisService, { userId, isOwner, branchId, actionDescription: 'registrar cambios' });
    const { lines, returnedTotal, newTotal, difference } = await planExchange(this.entityManager, { tenantId, ...content });
    return { lines, returnedTotal, newTotal, difference };
  }
}
