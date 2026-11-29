import { HttpStatus, Logger } from '@nestjs/common';
import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { EntityManager } from 'typeorm';
import { AppException } from '../../../../../common/errors/app.exception';
import { isUniqueViolation } from '../../../../../common/errors/database-errors';
import { ErrorCode } from '../../../../../common/errors/error-codes';
import { TenantPaymentMethod } from '../../../domain/entities/tenant-payment-method.entity';
import { assertPaymentMethodChange } from '../../../domain/services/payment-method-rules';
import { PaymentMethodResponse, toPaymentMethodResponse } from '../../read-models/payment-method';
import { assertPaymentMethodNameFree, paymentMethodNameTaken } from '../../services/payment-method-name';
import { listPaymentMethods } from '../../services/payment-methods';
import { UpdatePaymentMethodCommand } from './update-payment-method.command';

/** Cambia el nombre, si pide referencia o si está activo. El código y el tipo no cambian nunca. */
@CommandHandler(UpdatePaymentMethodCommand)
export class UpdatePaymentMethodHandler implements ICommandHandler<UpdatePaymentMethodCommand> {
  private readonly logger = new Logger(UpdatePaymentMethodHandler.name);

  constructor(private readonly entityManager: EntityManager) {}

  async execute(command: UpdatePaymentMethodCommand): Promise<PaymentMethodResponse> {
    const { tenantId, id, name, requiresReference, isActive } = command;
    this.logger.log(`Updating payment method ${id} for Tenant: ${tenantId}`);

    const methods = await listPaymentMethods(this.entityManager, tenantId);
    const method = methods.find((candidate) => candidate.id === id);
    if (!method) throw new AppException(ErrorCode.PaymentMethodNotFound, 'Método de pago no encontrado.', HttpStatus.NOT_FOUND, { id });

    assertPaymentMethodChange(method, { isActive, requiresReference });
    if (name !== undefined) assertPaymentMethodNameFree(methods, name, id);

    const changes = {
      name: name ?? method.name,
      requiresReference: requiresReference ?? method.requiresReference,
      isActive: isActive ?? method.isActive,
    };
    try {
      await this.entityManager.getRepository(TenantPaymentMethod).update({ id, tenantId }, changes);
    } catch (error) {
      if (isUniqueViolation(error)) throw paymentMethodNameTaken(changes.name);
      throw error;
    }
    return toPaymentMethodResponse(Object.assign(method, changes));
  }
}
