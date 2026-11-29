import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { APP_PERMISSIONS } from '../../../../common/enums/permissions.enum';
import { CurrentUser } from '../../../auth/decorators/current-user.decorator';
import { RequireAnyPermissions, RequirePermissions } from '../../../auth/decorators/permissions.decorator';
import { CreatePaymentMethodCommand } from '../../application/commands/create-payment-method/create-payment-method.command';
import { ReorderPaymentMethodsCommand } from '../../application/commands/reorder-payment-methods/reorder-payment-methods.command';
import { UpdatePaymentMethodCommand } from '../../application/commands/update-payment-method/update-payment-method.command';
import { GetPaymentMethodsQuery } from '../../application/queries/get-payment-methods/get-payment-methods.query';
import { PaymentMethodResponse } from '../../application/read-models/payment-method';
import { CreatePaymentMethodDto, ReorderPaymentMethodsDto, UpdatePaymentMethodDto } from '../dtos/payment-method.dto';

@Controller('payment-methods')
export class PaymentMethodsController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  /** Los usa quien cobra, devuelve, consulta ventas o configura la tienda. */
  @Get()
  @RequireAnyPermissions(APP_PERMISSIONS.POS_SELL, APP_PERMISSIONS.SALES_GET, APP_PERMISSIONS.SALES_REFUND, APP_PERMISSIONS.SETTINGS_GET)
  async find(@CurrentUser('tenantId') tenantId: string): Promise<PaymentMethodResponse[]> {
    return this.queryBus.execute<GetPaymentMethodsQuery, PaymentMethodResponse[]>(new GetPaymentMethodsQuery(tenantId));
  }

  @Post()
  @RequirePermissions(APP_PERMISSIONS.SETTINGS_EDIT)
  async create(@CurrentUser('tenantId') tenantId: string, @Body() dto: CreatePaymentMethodDto): Promise<PaymentMethodResponse> {
    return this.commandBus.execute<CreatePaymentMethodCommand, PaymentMethodResponse>(
      new CreatePaymentMethodCommand(tenantId, dto.name, dto.type, dto.requiresReference === true),
    );
  }

  /** Va antes que `:id` para que `order` no se lea como un id. */
  @Put('order')
  @RequirePermissions(APP_PERMISSIONS.SETTINGS_EDIT)
  async reorder(@CurrentUser('tenantId') tenantId: string, @Body() dto: ReorderPaymentMethodsDto) {
    await this.commandBus.execute<ReorderPaymentMethodsCommand, void>(new ReorderPaymentMethodsCommand(tenantId, dto.ids));
    return { message: 'Orden guardado.' };
  }

  @Put(':id')
  @RequirePermissions(APP_PERMISSIONS.SETTINGS_EDIT)
  async update(
    @CurrentUser('tenantId') tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePaymentMethodDto,
  ): Promise<PaymentMethodResponse> {
    return this.commandBus.execute<UpdatePaymentMethodCommand, PaymentMethodResponse>(
      new UpdatePaymentMethodCommand(tenantId, id, dto.name, dto.requiresReference, dto.isActive),
    );
  }
}
