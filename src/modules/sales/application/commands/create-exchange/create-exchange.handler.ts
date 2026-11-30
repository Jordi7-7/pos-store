import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { HttpStatus, Logger } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { CreateExchangeCommand } from './create-exchange.command';
import { Exchange, EXCHANGE_CLIENT_REQUEST_INDEX } from '../../../domain/entities/exchange.entity';
import { CashSession } from '../../../domain/entities/cash-session.entity';
import { PaymentMethod } from '../../../domain/entities/sale-payment.entity';
import { ExchangeReceipt } from '../../read-models/exchange-receipt';
import { lockCashSession } from '../../services/cash-session-lock';
import { lockCashRegister } from '../../services/invoice-number';
import { ExchangePlan, planExchange } from '../../services/exchange-planning';
import { loadExchangeReceipt } from '../../services/exchange-receipts';
import { lockSale, registerRefund } from '../../services/refund-registration';
import { priceAndAllocate, registerSale, SaleRegistration } from '../../services/sale-registration';
import { findBranchOrFail } from '../../../../branches/application/services/branch-lookup';
import { lockStockInOrder } from '../../../../products/application/services/inventory-stock';
import { RedisService } from '../../../../../common/redis/redis.service';
import { Money } from '../../../../../common/domain/money';
import { AppException } from '../../../../../common/errors/app.exception';
import { ErrorCode } from '../../../../../common/errors/error-codes';
import { isUniqueViolation } from '../../../../../common/errors/database-errors';

const DEFAULT_REASON = 'Cambio de prenda';

/**
 * Cambio de prenda en una sola transacción: devuelve lo que trae el cliente, vende lo que se lleva y deja las dos
 * operaciones unidas. Se guarda todo o nada, y un reintento no lo repite. Con el mismo método en las dos, lo que se
 * mueve en ese método es justo la diferencia.
 */
@CommandHandler(CreateExchangeCommand)
export class CreateExchangeHandler implements ICommandHandler<CreateExchangeCommand> {
  private readonly logger = new Logger(CreateExchangeHandler.name);

  constructor(
    private readonly entityManager: EntityManager,
    private readonly redisService: RedisService,
  ) {}

  async execute(command: CreateExchangeCommand): Promise<ExchangeReceipt> {
    const { tenantId } = command;

    const replay = await this.findReplay(this.entityManager, command);
    if (replay) return loadExchangeReceipt(this.entityManager, tenantId, replay.id);

    try {
      const exchangeId = await this.entityManager.transaction((manager) => this.register(manager, command));
      return await loadExchangeReceipt(this.entityManager, tenantId, exchangeId);
    } catch (error) {
      // El mismo intento enviado a la vez: el índice único revierte entero el segundo
      if (isUniqueViolation(error, EXCHANGE_CLIENT_REQUEST_INDEX)) {
        const winner = await this.findReplay(this.entityManager, command);
        if (winner) return loadExchangeReceipt(this.entityManager, tenantId, winner.id);
      }
      throw error;
    }
  }

  private async register(manager: EntityManager, command: CreateExchangeCommand): Promise<string> {
    const { tenantId, userId, exchange } = command;
    const { branchId, cashSessionId, originalSaleId } = exchange;

    await findBranchOrFail(manager, tenantId, branchId);
    await lockCashSession(manager, cashSessionId, 'share');
    await lockSale(manager, tenantId, originalSaleId);
    // Un reintento simultáneo esperó ese bloqueo: el cambio ya está
    const replay = await this.findReplay(manager, command);
    if (replay) return replay.id;

    const plan = await planExchange(manager, { tenantId, ...exchange });
    this.assertShownDifference(plan, exchange.expectedDifference);
    await this.lockInSaleOrder(manager, command, plan);

    const method = exchange.paymentMethod ?? PaymentMethod.EFECTIVO;
    const refund = await registerRefund(manager, this.redisService, {
      tenantId,
      userId,
      branchId,
      cashSessionId,
      saleId: originalSaleId,
      items: exchange.returned,
      reason: exchange.reason?.trim() || DEFAULT_REASON,
      paymentMethod: method,
    });
    const sale = await this.sellNewItems(manager, command, plan, method);

    const saved = await manager.getRepository(Exchange).save(
      manager.getRepository(Exchange).create({
        tenantId,
        branchId,
        cashSessionId,
        userId,
        originalSaleId,
        refundId: refund.id,
        newSaleId: sale.id,
        clientRequestId: exchange.clientRequestId,
      }),
    );
    this.logger.log(`Exchange registered: ID ${saved.id}, difference ${plan.difference}`);
    return saved.id;
  }

  private sellNewItems(manager: EntityManager, { tenantId, userId, exchange }: CreateExchangeCommand, plan: ExchangePlan, method: string) {
    const registration: SaleRegistration = {
      tenantId,
      userId,
      branchId: exchange.branchId,
      cashSessionId: exchange.cashSessionId,
      // Un cliente borrado después de la compra no puede recibir ventas nuevas: pasa a consumidor final
      customerId: plan.originalSale.customer && !plan.originalSale.customer.deletedAt ? plan.originalSale.customer.id : undefined,
      items: plan.lines.map(({ variantId, quantity, price, discountAmount, discountType, discountRate }) => ({ variantId, quantity, price, discountAmount, discountType, discountRate })),
      // Una prenda nueva de $0 no tiene pago
      payments: plan.newTotal > 0 ? [{ paymentMethod: method, amount: plan.newTotal, referenceNumber: exchange.referenceNumber }] : [],
      referenceOptional: plan.difference <= 0,
    };
    return registerSale(manager, this.redisService, registration, priceAndAllocate(registration));
  }

  /**
   * Toma de antemano los bloqueos en el mismo orden que una venta (la caja y después el stock, por variante): como el
   * cambio devuelve antes de vender, sin esto se cruzaría con una venta o con otro cambio simultáneo.
   */
  private async lockInSaleOrder(manager: EntityManager, { exchange }: CreateExchangeCommand, plan: ExchangePlan): Promise<void> {
    const session = await manager.getRepository(CashSession).findOne({ where: { id: exchange.cashSessionId }, select: { id: true, cashRegisterId: true } });
    if (session?.cashRegisterId) await lockCashRegister(manager, session.cashRegisterId);

    await lockStockInOrder(manager, exchange.branchId, [...exchange.returned, ...plan.lines].map((line) => line.variantId));
  }

  private assertShownDifference(plan: ExchangePlan, expected: number): void {
    if (Money.of(plan.difference).equals(Money.of(expected))) return;
    throw new AppException(
      ErrorCode.ExchangeTotalChanged,
      'Los importes del cambio ya no son los que se mostraron; revísalos y confirma otra vez.',
      HttpStatus.CONFLICT,
      { difference: plan.difference, expectedDifference: expected },
    );
  }

  /** El cambio ya registrado con este identificador, si existe. Reutilizarlo para otro cambio es un error. */
  private async findReplay(manager: EntityManager, { tenantId, userId, exchange }: CreateExchangeCommand): Promise<Exchange | null> {
    const existing = await manager.getRepository(Exchange).findOne({
      where: { tenantId, clientRequestId: exchange.clientRequestId },
      relations: { refund: true, newSale: true },
    });
    if (!existing) return null;

    const difference = Money.of(existing.newSale.total).minus(Money.of(existing.refund.totalRefunded));
    const sameExchange =
      existing.originalSaleId === exchange.originalSaleId &&
      existing.cashSessionId === exchange.cashSessionId &&
      existing.userId === userId &&
      difference.equals(Money.of(exchange.expectedDifference));
    if (!sameExchange) {
      this.logger.warn(`Exchange rejected: clientRequestId already used by a different exchange in Tenant ${tenantId}`);
      throw new AppException(ErrorCode.IdempotencyKeyReused, 'Ese identificador ya se usó en otro cambio distinto.', HttpStatus.CONFLICT);
    }
    return existing;
  }
}
