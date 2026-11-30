import { Controller, Post, Body, Param, Get, Query } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { Sale } from '../../domain/entities/sale.entity';
import { ProcessOfflineSaleDto, ProcessSaleDto } from '../dtos/process-sale.dto';
import { ProcessSaleCommand } from '../../application/commands/process-sale/process-sale.command';
import { OpenCashSessionDto } from '../dtos/open-cash-session.dto';
import { OpenCashSessionCommand } from '../../application/commands/open-cash-session/open-cash-session.command';
import { CloseCashSessionDto } from '../dtos/close-cash-session.dto';
import { CloseCashSessionCommand } from '../../application/commands/close-cash-session/close-cash-session.command';
import { RegisterExpenseDto } from '../dtos/register-expense.dto';
import { RegisterExpenseCommand } from '../../application/commands/register-expense/register-expense.command';
import { ProcessRefundDto } from '../dtos/process-refund.dto';
import { ProcessRefundCommand } from '../../application/commands/process-refund/process-refund.command';
import { GetCashSessionsQuery } from '../../application/queries/get-cash-sessions/get-cash-sessions.query';
import { GetCashSessionDetailsQuery } from '../../application/queries/get-cash-session-details/get-cash-session-details.query';
import { GetSaleByInvoiceQuery } from '../../application/queries/get-sale-by-invoice/get-sale-by-invoice.query';
import { GetSalesByVariantQuery } from '../../application/queries/get-sales-by-variant/get-sales-by-variant.query';
import { GetSalesPaginatedQuery } from '../../application/queries/get-sales-paginated/get-sales-paginated.query';
import { GetExpensesQuery } from '../../application/queries/get-expenses/get-expenses.query';
import { GetRefundsQuery } from '../../application/queries/get-refunds/get-refunds.query';
import { GetActiveCashSessionQuery } from '../../application/queries/get-active-cash-session/get-active-cash-session.query';
import { CurrentUser } from '../../../auth/decorators/current-user.decorator';
import { CashSession } from '../../domain/entities/cash-session.entity';
import { Expense } from '../../domain/entities/expense.entity';
import { Refund } from '../../domain/entities/refund.entity';
import { RequirePermissions, RequireAnyPermissions } from '../../../auth/decorators/permissions.decorator';
import { APP_PERMISSIONS } from '../../../../common/enums/permissions.enum';
import { parseLimit, parsePage } from '../../../../common/utils/pagination';

@Controller('sales')
export class SalesController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Get('cash-sessions/active')
  @RequireAnyPermissions(
    APP_PERMISSIONS.CASH_SESSIONS_GET,
    APP_PERMISSIONS.POS_SELL,
    APP_PERMISSIONS.CASH_OPEN_CLOSE,
  )
  async getActiveSession(
    @CurrentUser('tenantId') tenantId: string,
    @CurrentUser('sub') userId: string,
    @CurrentUser('isOwner') isOwner: boolean,
    @Query('branchId') branchId?: string,
    @Query('cashRegisterId') cashRegisterId?: string,
  ) {
    return this.queryBus.execute(
      new GetActiveCashSessionQuery(tenantId, userId, isOwner, branchId, cashRegisterId),
    );
  }

  @Post()
  @RequirePermissions(APP_PERMISSIONS.POS_SELL)
  async process(
    @CurrentUser('tenantId') tenantId: string,
    @CurrentUser('sub') userId: string,
    @Body() dto: ProcessSaleDto,
  ) {
    return this.commandBus.execute(
      new ProcessSaleCommand(
        tenantId,
        userId,
        dto.branchId,
        dto.cashSessionId,
        dto.customerId,
        dto.items,
        dto.payments,
        dto.discountType,
        dto.discountRate,
        dto.discountAmount,
        dto.clientRequestId,
      ),
    );
  }

  /**
   * Sincroniza una venta hecha sin conexión. Es la misma operación que `POST /sales` (misma lógica de precios, stock y
   * folio), pero con los tres datos del modo sin conexión obligatorios: así una venta normal no puede cambiar su hora.
   */
  @Post('offline')
  @RequirePermissions(APP_PERMISSIONS.POS_SELL)
  async processOffline(
    @CurrentUser('tenantId') tenantId: string,
    @CurrentUser('sub') userId: string,
    @Body() dto: ProcessOfflineSaleDto,
  ): Promise<Sale> {
    return this.commandBus.execute<ProcessSaleCommand, Sale>(
      new ProcessSaleCommand(
        tenantId,
        userId,
        dto.branchId,
        dto.cashSessionId,
        dto.customerId,
        dto.items,
        dto.payments,
        dto.discountType,
        dto.discountRate,
        dto.discountAmount,
        dto.clientRequestId,
        new Date(dto.occurredAt),
        dto.offlineReference,
      ),
    );
  }

  @Get('paginated')
  @RequirePermissions(APP_PERMISSIONS.SALES_GET)
  async findSalesPaginated(
    @CurrentUser('tenantId') tenantId: string,
    @CurrentUser('sub') userId: string,
    @CurrentUser('isOwner') isOwner: boolean,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('branchId') branchId?: string,
    @Query('paymentMethod') paymentMethod?: string,
  ) {
    return this.queryBus.execute(new GetSalesPaginatedQuery(
      tenantId,
      startDate,
      endDate,
      parsePage(page),
      parseLimit(limit),
      branchId || undefined,
      userId,
      isOwner,
      paymentMethod || undefined,
    ));
  }

  @Get('by-variant/:variantId')
  @RequireAnyPermissions(APP_PERMISSIONS.PRODUCTS_GET, APP_PERMISSIONS.SALES_GET)
  async findSalesByVariant(
    @CurrentUser('tenantId') tenantId: string,
    @CurrentUser('sub') userId: string,
    @CurrentUser('isOwner') isOwner: boolean,
    @Param('variantId') variantId: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('branchId') branchId?: string,
  ) {
    return this.queryBus.execute(new GetSalesByVariantQuery(
      tenantId,
      variantId,
      parsePage(page),
      parseLimit(limit),
      branchId || undefined,
      userId,
      isOwner,
    ));
  }

  @Post('cash-sessions/open')
  @RequirePermissions(APP_PERMISSIONS.CASH_OPEN_CLOSE)
  async openSession(
    @CurrentUser('tenantId') tenantId: string,
    @CurrentUser('sub') userId: string,
    @Body() dto: OpenCashSessionDto,
  ) {
    return this.commandBus.execute(
      new OpenCashSessionCommand(
        tenantId,
        userId,
        dto.branchId,
        dto.openingBalance,
        dto.cashRegisterId,
      ),
    );
  }

  @Post('cash-sessions/:id/close')
  @RequirePermissions(APP_PERMISSIONS.CASH_OPEN_CLOSE)
  async closeSession(
    @CurrentUser('tenantId') tenantId: string,
    @CurrentUser('sub') userId: string,
    @Param('id') id: string,
    @Body() dto: CloseCashSessionDto,
  ) {
    return this.commandBus.execute(
      new CloseCashSessionCommand(
        tenantId,
        userId,
        id,
        dto.closingBalance,
      ),
    );
  }

  @Post('expenses')
  @RequirePermissions(APP_PERMISSIONS.CASH_CREATE_EXPENSE)
  async registerExpense(
    @CurrentUser('tenantId') tenantId: string,
    @CurrentUser('sub') userId: string,
    @Body() dto: RegisterExpenseDto,
  ) {
    return this.commandBus.execute(
      new RegisterExpenseCommand(
        tenantId,
        dto.branchId,
        dto.description,
        dto.amount,
        dto.category,
        userId,
        dto.cashSessionId,
      ),
    );
  }

  @Get('expenses')
  @RequirePermissions(APP_PERMISSIONS.CASH_SESSIONS_GET)
  async findExpenses(
    @CurrentUser('tenantId') tenantId: string,
    @CurrentUser('sub') userId: string,
    @CurrentUser('isOwner') isOwner: boolean,
    @Query('cashSessionId') cashSessionId?: string,
  ) {
    return this.queryBus.execute<GetExpensesQuery, Expense[]>(new GetExpensesQuery(tenantId, cashSessionId, userId, isOwner));
  }

  @Post('refunds')
  @RequirePermissions(APP_PERMISSIONS.SALES_REFUND)
  async processRefund(
    @CurrentUser('tenantId') tenantId: string,
    @CurrentUser('sub') userId: string,
    @Body() dto: ProcessRefundDto,
  ) {
    return this.commandBus.execute(
      new ProcessRefundCommand(
        tenantId,
        userId,
        dto.branchId,
        dto.saleId,
        dto.cashSessionId,
        dto.reason,
        dto.items,
        dto.paymentMethod,
        dto.clientRequestId,
      ),
    );
  }

  @Get('refunds')
  @RequirePermissions(APP_PERMISSIONS.SALES_GET)
  async getRefunds(
    @CurrentUser('tenantId') tenantId: string,
    @CurrentUser('sub') userId: string,
    @CurrentUser('isOwner') isOwner: boolean,
    @Query('cashSessionId') cashSessionId?: string,
    @Query('saleId') saleId?: string,
  ) {
    return this.queryBus.execute<GetRefundsQuery, Refund[]>(new GetRefundsQuery(tenantId, cashSessionId, saleId, userId, isOwner));
  }

  @Get('cash-sessions')
  @RequirePermissions(APP_PERMISSIONS.CASH_SESSIONS_GET)
  async getCashSessions(
    @CurrentUser('tenantId') tenantId: string,
    @CurrentUser('sub') userId: string,
    @CurrentUser('isOwner') isOwner: boolean,
    @Query('branchId') branchId?: string,
  ) {
    return this.queryBus.execute(new GetCashSessionsQuery(tenantId, branchId, userId, isOwner));
  }

  @Get('cash-sessions/:id/details')
  // Quien cierra caja necesita ver el efectivo esperado y los movimientos del turno
  @RequireAnyPermissions(APP_PERMISSIONS.CASH_SESSIONS_GET, APP_PERMISSIONS.CASH_OPEN_CLOSE)
  async getCashSessionDetails(
    @CurrentUser('tenantId') tenantId: string,
    @CurrentUser('sub') userId: string,
    @CurrentUser('isOwner') isOwner: boolean,
    @Param('id') id: string,
  ) {
    return this.queryBus.execute(new GetCashSessionDetailsQuery(tenantId, id, userId, isOwner));
  }

  @Get('invoice/:invoiceNumber')
  @RequirePermissions(APP_PERMISSIONS.SALES_GET)
  async getSaleByInvoice(
    @CurrentUser('tenantId') tenantId: string,
    @CurrentUser('sub') userId: string,
    @CurrentUser('isOwner') isOwner: boolean,
    @Param('invoiceNumber') invoiceNumber: string,
  ) {
    return this.queryBus.execute(new GetSaleByInvoiceQuery(tenantId, invoiceNumber, userId, isOwner));
  }
}
