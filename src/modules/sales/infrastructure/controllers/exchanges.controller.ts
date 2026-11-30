import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { CreateExchangeCommand } from '../../application/commands/create-exchange/create-exchange.command';
import { QuoteExchangeQuery } from '../../application/queries/quote-exchange/quote-exchange.query';
import { CurrentUser } from '../../../auth/decorators/current-user.decorator';
import { RequirePermissions } from '../../../auth/decorators/permissions.decorator';
import { APP_PERMISSIONS } from '../../../../common/enums/permissions.enum';
import { CreateExchangeDto, QuoteExchangeDto } from '../dtos/exchange.dto';

/** Cambios de prenda. Un cambio devuelve y vende a la vez: exige los dos permisos. */
@Controller('sales/exchanges')
@RequirePermissions(APP_PERMISSIONS.SALES_REFUND, APP_PERMISSIONS.POS_SELL)
export class ExchangesController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Post('quote')
  @HttpCode(HttpStatus.OK)
  quote(@CurrentUser('tenantId') tenantId: string, @CurrentUser('sub') userId: string, @CurrentUser('isOwner') isOwner: boolean, @Body() dto: QuoteExchangeDto) {
    const { branchId, originalSaleId, returned, newItems } = dto;
    return this.queryBus.execute(new QuoteExchangeQuery(tenantId, userId, isOwner, branchId, { originalSaleId, returned, newItems }));
  }

  @Post()
  create(@CurrentUser('tenantId') tenantId: string, @CurrentUser('sub') userId: string, @Body() dto: CreateExchangeDto) {
    return this.commandBus.execute(new CreateExchangeCommand(tenantId, userId, dto));
  }
}
