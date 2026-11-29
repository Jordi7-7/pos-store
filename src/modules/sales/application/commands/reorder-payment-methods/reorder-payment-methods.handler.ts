import { HttpStatus, Logger } from '@nestjs/common';
import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { EntityManager } from 'typeorm';
import { AppException } from '../../../../../common/errors/app.exception';
import { ErrorCode } from '../../../../../common/errors/error-codes';
import { findOrderProblem } from '../../../../products/domain/attribute-order';
import { TenantPaymentMethod } from '../../../domain/entities/tenant-payment-method.entity';
import { ReorderPaymentMethodsCommand } from './reorder-payment-methods.command';

/** Fija el orden en que salen los métodos al cobrar. La lista debe traerlos todos. */
@CommandHandler(ReorderPaymentMethodsCommand)
export class ReorderPaymentMethodsHandler implements ICommandHandler<ReorderPaymentMethodsCommand> {
  private readonly logger = new Logger(ReorderPaymentMethodsHandler.name);

  constructor(private readonly entityManager: EntityManager) {}

  execute(command: ReorderPaymentMethodsCommand): Promise<void> {
    const { tenantId, ids } = command;
    this.logger.log(`Reordering ${ids.length} payment methods for Tenant: ${tenantId}`);

    return this.entityManager.transaction(async (manager) => {
      const repo = manager.getRepository(TenantPaymentMethod);
      // Se bloquean en orden fijo: dos reordenamientos a la vez no se mezclan
      const current = await repo.find({ where: { tenantId }, lock: { mode: 'pessimistic_write' }, order: { id: 'ASC' } });
      const problem = findOrderProblem(current.map((method) => method.id), ids);
      if (problem) {
        throw new AppException(ErrorCode.PaymentMethodOrderStale, 'La lista de métodos cambió mientras la ordenabas; recárgala y vuelve a intentarlo.', HttpStatus.CONFLICT, { problem });
      }
      for (const [index, id] of ids.entries()) {
        await repo.update({ id, tenantId }, { sortOrder: index + 1 });
      }
    });
  }
}
