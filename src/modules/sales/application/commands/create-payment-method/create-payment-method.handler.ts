import { HttpStatus, Logger } from '@nestjs/common';
import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { EntityManager } from 'typeorm';
import { isUniqueViolation } from '../../../../../common/errors/database-errors';
import { TenantPaymentMethod } from '../../../domain/entities/tenant-payment-method.entity';
import { paymentMethodCode } from '../../../domain/services/payment-method-rules';
import { PaymentMethodResponse, toPaymentMethodResponse } from '../../read-models/payment-method';
import { listPaymentMethods } from '../../services/payment-methods';
import { assertPaymentMethodNameFree, paymentMethodNameTaken } from '../../services/payment-method-name';
import { CreatePaymentMethodCommand } from './create-payment-method.command';

@CommandHandler(CreatePaymentMethodCommand)
export class CreatePaymentMethodHandler implements ICommandHandler<CreatePaymentMethodCommand> {
  private readonly logger = new Logger(CreatePaymentMethodHandler.name);

  constructor(private readonly entityManager: EntityManager) {}

  async execute(command: CreatePaymentMethodCommand): Promise<PaymentMethodResponse> {
    const { tenantId, name, type, requiresReference } = command;
    this.logger.log(`Creating payment method of type ${type} for Tenant: ${tenantId}`);

    const methods = await listPaymentMethods(this.entityManager, tenantId);
    assertPaymentMethodNameFree(methods, name);

    const repo = this.entityManager.getRepository(TenantPaymentMethod);
    try {
      const saved = await repo.save(
        repo.create({
          tenantId,
          name,
          type,
          requiresReference,
          code: paymentMethodCode(name, new Set(methods.map((method) => method.code))),
          sortOrder: Math.max(0, ...methods.map((method) => method.sortOrder)) + 1,
        }),
      );
      return toPaymentMethodResponse(saved);
    } catch (error) {
      // Dos altas a la vez: la segunda choca con el índice único
      if (isUniqueViolation(error)) throw paymentMethodNameTaken(name, HttpStatus.CONFLICT);
      throw error;
    }
  }
}
