import { Column, Entity, Index, JoinColumn, ManyToOne, OneToOne } from 'typeorm';
import { BaseEntity } from '../../../../common/database/base.entity';
import { Branch } from '../../../branches/domain/entities/branch.entity';
import { User } from '../../../users/domain/entities/user.entity';
import { Refund } from './refund.entity';
import { Sale } from './sale.entity';

/** Índice único que impide registrar dos veces el mismo cambio reintentado por el cliente. */
export const EXCHANGE_CLIENT_REQUEST_INDEX = 'UQ_exchanges_tenant_client_request';

/** Un cambio de prenda: une la venta de la que viene, lo que se devolvió y la venta de lo que se llevó. */
@Entity('exchanges')
@Index(EXCHANGE_CLIENT_REQUEST_INDEX, ['tenantId', 'clientRequestId'], { unique: true })
export class Exchange extends BaseEntity {
  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  @ManyToOne(() => Branch)
  @JoinColumn({ name: 'branch_id' })
  branch: Branch;

  @Column({ name: 'cash_session_id', type: 'uuid' })
  cashSessionId: string;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId: string | null;

  @ManyToOne(() => User)
  @JoinColumn({ name: 'user_id' })
  user: User | null;

  @Column({ name: 'original_sale_id', type: 'uuid' })
  originalSaleId: string;

  @ManyToOne(() => Sale)
  @JoinColumn({ name: 'original_sale_id' })
  originalSale: Sale;

  @Column({ name: 'refund_id', type: 'uuid' })
  refundId: string;

  @OneToOne(() => Refund)
  @JoinColumn({ name: 'refund_id' })
  refund: Refund;

  @Column({ name: 'new_sale_id', type: 'uuid' })
  newSaleId: string;

  @OneToOne(() => Sale)
  @JoinColumn({ name: 'new_sale_id' })
  newSale: Sale;

  @Column({ name: 'client_request_id', type: 'varchar', length: 64 })
  clientRequestId: string;
}
