import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '../../../../common/database/base.entity';
import { Tenant } from '../../../tenants/domain/entities/tenant.entity';
import { PaymentMethodType } from '../enums/payment-method-type.enum';

/** Índice único del código de un método dentro de la tienda (entre los no eliminados). */
export const PAYMENT_METHOD_CODE_INDEX = 'UQ_payment_methods_tenant_code';

/** Índice único del nombre sin distinguir mayúsculas; lo crea la migración (es de expresión y no se declara aquí). */
export const PAYMENT_METHOD_NAME_INDEX = 'UQ_payment_methods_tenant_name_ci';

/** Un método de pago que ofrece una tienda. Los que ya se usaron se desactivan, no se borran. */
@Entity('payment_methods')
@Index(PAYMENT_METHOD_CODE_INDEX, ['tenantId', 'code'], { unique: true, where: 'deleted_at IS NULL' })
export class TenantPaymentMethod extends BaseEntity {
  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenant_id' })
  tenant: Tenant;

  /** Identificador estable que se guarda en cada pago; no cambia aunque se renombre. */
  @Column({ type: 'varchar', length: 40 })
  code: string;

  @Column({ type: 'varchar', length: 40 })
  name: string;

  @Column({ type: 'varchar' })
  type: PaymentMethodType;

  /** Obliga a anotar el número de comprobante al cobrar. */
  @Column({ name: 'requires_reference', type: 'boolean', default: false })
  requiresReference: boolean;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive: boolean;

  @Column({ name: 'sort_order', type: 'int', default: 0 })
  sortOrder: number;
}
