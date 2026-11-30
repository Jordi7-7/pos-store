import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { Logger } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { ProcessRefundCommand } from './process-refund.command';
import { Refund, REFUND_CLIENT_REQUEST_INDEX } from '../../../domain/entities/refund.entity';
import { assertValidRefundRequests } from '../../../domain/services/refund-plan';
import { findRefundReplay, registerRefund } from '../../services/refund-registration';
import { RedisService } from '../../../../../common/redis/redis.service';
import { isUniqueViolation } from '../../../../../common/errors/database-errors';

@CommandHandler(ProcessRefundCommand)
export class ProcessRefundHandler implements ICommandHandler<ProcessRefundCommand> {
  private readonly logger = new Logger(ProcessRefundHandler.name);

  constructor(
    private readonly entityManager: EntityManager,
    private readonly redisService: RedisService,
  ) {}

  async execute(command: ProcessRefundCommand): Promise<Refund> {
    const { tenantId, saleId, items } = command;
    this.logger.log(`Processing refund for Sale ID: ${saleId} under Tenant: ${tenantId}`);

    try {
      assertValidRefundRequests(items);
    } catch (error) {
      this.logger.warn(`Refund rejected: invalid quantities for Sale ID ${saleId}`);
      throw error;
    }

    // Reintento de una devolución ya registrada: se responde con la misma, aunque el turno ya esté cerrado
    const replay = await findRefundReplay(this.entityManager, command);
    if (replay) return replay;

    try {
      return await this.entityManager.transaction((manager) => registerRefund(manager, this.redisService, command));
    } catch (error) {
      // La misma clave enviada a la vez sobre dos ventas: el índice único revierte la segunda entera
      if (isUniqueViolation(error, REFUND_CLIENT_REQUEST_INDEX)) {
        const winner = await findRefundReplay(this.entityManager, command);
        if (winner) return winner;
      }
      throw error;
    }
  }
}
