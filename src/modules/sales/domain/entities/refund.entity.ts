import { Entity, Column, ManyToOne, JoinColumn, OneToMany, Index } from 'typeorm';
import { BaseEntity } from '../../../../common/database/base.entity';
import { Tenant } from '../../../tenants/domain/entities/tenant.entity';
import { Branch } from '../../../branches/domain/entities/branch.entity';
import { Sale } from './sale.entity';
import { CashSession } from './cash-session.entity';
import { User } from '../../../users/domain/entities/user.entity';
import { ColumnNumericTransformer } from '../../../../common/database/numeric-transformer';
import { RefundItem } from './refund-item.entity';
import { PaymentMethodType } from '../enums/payment-method-type.enum';

/** Índice único que impide registrar dos veces la misma devolución reintentada por el cliente. */
export const REFUND_CLIENT_REQUEST_INDEX = 'UQ_refunds_tenant_client_request';

@Entity('refunds')
@Index(REFUND_CLIENT_REQUEST_INDEX, ['tenantId', 'clientRequestId'], { unique: true, where: '"client_request_id" IS NOT NULL' })
export class Refund extends BaseEntity {
  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @ManyToOne(() => Tenant)
  @JoinColumn({ name: 'tenant_id' })
  tenant: Tenant;

  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  @ManyToOne(() => Branch)
  @JoinColumn({ name: 'branch_id' })
  branch: Branch;

  @Column({ name: 'sale_id', type: 'uuid' })
  saleId: string;

  @ManyToOne(() => Sale)
  @JoinColumn({ name: 'sale_id' })
  sale: Sale;

  @Column({ name: 'cash_session_id', type: 'uuid' })
  cashSessionId: string;

  @ManyToOne(() => CashSession)
  @JoinColumn({ name: 'cash_session_id' })
  cashSession: CashSession;

  @Column({
    name: 'total_refunded',
    type: 'numeric',
    precision: 10,
    scale: 2,
    transformer: new ColumnNumericTransformer(),
  })
  totalRefunded: number;

  @Column()
  reason: string;

  /** Cómo se devolvió el dinero (código del método). Nulo solo en datos de una versión anterior: fue en efectivo. */
  @Column({ name: 'payment_method', type: 'varchar', nullable: true })
  paymentMethod: string | null;

  /** Nombre y tipo que tenía el método en ese momento: cambiar la configuración no reescribe el historial. Nulos solo en datos escritos por una versión anterior. */
  @Column({ name: 'payment_method_name', type: 'varchar', length: 40, nullable: true })
  paymentMethodName: string | null;

  @Column({ name: 'payment_method_type', type: 'varchar', nullable: true })
  paymentMethodType: PaymentMethodType | null;

  @Column({ name: 'client_request_id', type: 'varchar', length: 64, nullable: true })
  clientRequestId: string | null;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId: string | null;

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'user_id' })
  user: User | null;

  @OneToMany(() => RefundItem, (item) => item.refund, { cascade: true })
  items: RefundItem[];
}
