import { IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { Between, EntityManager } from 'typeorm';
import { GetSalesPaginatedQuery } from './get-sales-paginated.query';
import { Sale } from '../../../domain/entities/sale.entity';
import { parseReportDates } from '../../../../reports/application/queries/parse-dates.helper';
import { loadSaleHistories } from '../../services/sale-history';
import { RedisService } from '../../../../../common/redis/redis.service';
import { assertUserCanAccessBranch } from '../../../../../common/security/branch-access.helper';

@QueryHandler(GetSalesPaginatedQuery)
export class GetSalesPaginatedHandler implements IQueryHandler<GetSalesPaginatedQuery> {
  constructor(
    private readonly entityManager: EntityManager,
    private readonly redisService: RedisService,
  ) {}

  async execute(query: GetSalesPaginatedQuery) {
    const { start, end } = await parseReportDates(
      this.entityManager,
      query.tenantId,
      query.startDateStr,
      query.endDateStr,
    );
    const salesQuery = this.entityManager.getRepository(Sale)
      .createQueryBuilder('sale')
      .leftJoin('sale.customer', 'customer')
      .leftJoin('sale.branch', 'branch')
      .where('sale.tenantId = :tenantId', { tenantId: query.tenantId })
      .andWhere('sale.createdAt BETWEEN :start AND :end', { start, end });

    // Role-based branch enforcement with Redis Cache-Aside
    await assertUserCanAccessBranch(this.entityManager, this.redisService, {
      userId: query.userId,
      isOwner: query.isOwner,
      branchId: query.branchId,
      actionDescription: 'consultar las ventas',
    });

    if (query.branchId) {
      salesQuery.andWhere('sale.branchId = :branchId', { branchId: query.branchId });
    }

    if (query.paymentMethod) {
      // EXISTS y no un JOIN: una venta con dos pagos no debe contar dos veces en la paginación
      salesQuery.andWhere(
        'EXISTS (SELECT 1 FROM sale_payments payment WHERE payment.sale_id = sale.id AND payment.payment_method = :paymentMethod AND payment.deleted_at IS NULL)',
        { paymentMethod: query.paymentMethod },
      );
    }

    salesQuery
      .select([
        'sale.id',
        'sale.invoiceNumber',
        'sale.createdAt',
        'sale.total',
        'sale.discountAmount',
        'sale.status',
        'customer.id',
        'customer.name',
        'branch.id',
        'branch.name',
      ])
      .orderBy('sale.createdAt', 'DESC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit);
    const [sales, total] = await salesQuery.getManyAndCount();
    const historyOf = await loadSaleHistories(this.entityManager, query.tenantId, sales.map((sale) => sale.id));

    return {
      data: sales.map((sale) => ({ ...sale, ...historyOf(sale.id) })),
      meta: {
        total,
        page: query.page,
        limit: query.limit,
        totalPages: Math.ceil(total / query.limit),
      },
    };
  }
}
