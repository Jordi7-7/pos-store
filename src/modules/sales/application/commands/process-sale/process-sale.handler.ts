import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { Logger, HttpStatus } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { ProcessSaleCommand } from './process-sale.command';
import { Sale, SALE_CLIENT_REQUEST_INDEX, SALE_OFFLINE_REFERENCE_INDEX } from '../../../domain/entities/sale.entity';
import { RedisService } from '../../../../../common/redis/redis.service';
import { AppException } from '../../../../../common/errors/app.exception';
import { ErrorCode } from '../../../../../common/errors/error-codes';
import { isUniqueViolation } from '../../../../../common/errors/database-errors';
import { Money } from '../../../../../common/domain/money';
import { priceAndAllocate, PricedSale, registerSale } from '../../services/sale-registration';

@CommandHandler(ProcessSaleCommand)
export class ProcessSaleHandler implements ICommandHandler<ProcessSaleCommand> {
  private readonly logger = new Logger(ProcessSaleHandler.name);

  constructor(
    private readonly entityManager: EntityManager,
    private readonly redisService: RedisService,
  ) {}

  async execute(command: ProcessSaleCommand): Promise<Sale> {
    const { tenantId, branchId, cashSessionId } = command;
    this.logger.log(`Processing sale for Tenant: ${tenantId}, Branch: ${branchId}, Cash Session: ${cashSessionId}`);

    if (!cashSessionId) {
      throw new AppException(ErrorCode.CashSessionRequired, 'Debes tener una sesión de caja abierta para registrar una venta.', HttpStatus.BAD_REQUEST);
    }

    const priced = this.priceOrReject(command);

    // Reintento de una venta ya registrada: se devuelve la misma, sin descontar stock ni cobrar otra vez
    const replay = await this.findReplay(command, cashSessionId, priced);
    if (replay) return replay;

    try {
      return await this.entityManager.transaction((manager) => registerSale(manager, this.redisService, command, priced));
    } catch (error) {
      // Dos reintentos simultáneos con el mismo identificador: el segundo choca con el índice único y se revierte entero
      const clash = isUniqueViolation(error, SALE_CLIENT_REQUEST_INDEX) || isUniqueViolation(error, SALE_OFFLINE_REFERENCE_INDEX);
      if (command.clientRequestId && clash) {
        const winner = await this.findReplay(command, cashSessionId, priced);
        if (winner) return winner;
      }
      // El número provisional ya lo tiene otra venta: error de negocio, nunca la violación cruda
      if (isUniqueViolation(error, SALE_OFFLINE_REFERENCE_INDEX)) {
        this.logger.warn(`Sale rejected: offline reference already used in Tenant ${command.tenantId}`);
        throw new AppException(ErrorCode.OfflineReferenceTaken, 'Ese número provisional ya se usó en otra venta.', HttpStatus.CONFLICT);
      }
      throw error;
    }
  }

  /** La venta ya registrada con este `clientRequestId`, si existe. Reutilizarlo para otra venta distinta es un error. */
  private async findReplay(command: ProcessSaleCommand, cashSessionId: string, priced: PricedSale): Promise<Sale | null> {
    const { tenantId, branchId, userId, clientRequestId } = command;
    if (!clientRequestId) return null;

    const existing = await this.entityManager.getRepository(Sale).findOne({
      where: { tenantId, clientRequestId },
      relations: { items: { variant: true }, payments: true },
    });
    if (!existing) return null;

    const sameSale =
      existing.branchId === branchId &&
      existing.cashSessionId === cashSessionId &&
      (existing.userId ?? null) === (userId ?? null) &&
      Money.of(existing.total).toNumber() === priced.pricing.total;
    if (!sameSale) {
      this.logger.warn(`Sale rejected: clientRequestId already used by a different sale in Tenant ${tenantId}`);
      throw new AppException(ErrorCode.IdempotencyKeyReused, 'Ese identificador ya se usó en otra venta distinta.', HttpStatus.CONFLICT);
    }
    this.logger.log(`Sale replay: returning existing sale ${existing.id} for clientRequestId`);
    await this.adoptOfflineReference(existing, command.offlineReference);
    return existing;
  }

  /**
   * La venta llegó al servidor pero la respuesta se perdió: la app la creyó sin conexión, imprimió un número provisional
   * y la sincroniza después. La venta ya existe, así que solo se le añade ese número para poder buscarla con el ticket.
   */
  private async adoptOfflineReference(sale: Sale, offlineReference: string | undefined): Promise<void> {
    const reference = offlineReference?.trim().toUpperCase();
    if (!reference || sale.offlineReference) return;
    try {
      await this.entityManager.getRepository(Sale).update({ id: sale.id }, { offlineReference: reference });
      sale.offlineReference = reference;
    } catch (error) {
      // Otra venta ya tiene ese número: la venta sigue siendo válida, solo se queda sin alias
      if (!isUniqueViolation(error, SALE_OFFLINE_REFERENCE_INDEX)) throw error;
      this.logger.warn(`Offline reference already used; sale ${sale.id} keeps no alias`);
    }
  }

  private priceOrReject(command: ProcessSaleCommand): PricedSale {
    try {
      return priceAndAllocate(command);
    } catch (error) {
      this.logger.warn(`Sale rejected: invalid amounts for Tenant ${command.tenantId} (${error instanceof Error ? error.message : 'unknown'})`);
      throw error;
    }
  }
}
