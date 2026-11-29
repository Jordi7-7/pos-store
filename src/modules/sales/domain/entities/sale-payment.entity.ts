import { Entity, Column, ManyToOne, JoinColumn } from 'typeorm';
import { BaseEntity } from '../../../../common/database/base.entity';
import { Sale } from './sale.entity';
import { ColumnNumericTransformer } from '../../../../common/database/numeric-transformer';
import { PaymentMethodType } from '../enums/payment-method-type.enum';

/** Códigos de los dos métodos con los que empieza toda tienda; cada tienda puede tener más (`payment_methods`). */
export enum PaymentMethod {
  EFECTIVO = 'EFECTIVO',
  TARJETA = 'TARJETA',
}

@Entity('sale_payments')
export class SalePayment extends BaseEntity {
  @Column({ name: 'sale_id', type: 'uuid' })
  saleId: string;

  @ManyToOne(() => Sale, (sale) => sale.payments, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'sale_id' })
  sale: Sale;

  /** Código del método (`payment_methods.code`). */
  @Column({
    type: 'varchar',
    name: 'payment_method',
  })
  paymentMethod: string;

  /** Nombre y tipo que tenía el método en ese momento: cambiar la configuración no reescribe el historial. Nulos solo en datos escritos por una versión anterior. */
  @Column({ name: 'payment_method_name', type: 'varchar', length: 40, nullable: true })
  paymentMethodName: string | null;

  @Column({ name: 'payment_method_type', type: 'varchar', nullable: true })
  paymentMethodType: PaymentMethodType | null;

  @Column({
    type: 'numeric',
    precision: 10,
    scale: 2,
    transformer: new ColumnNumericTransformer(),
  })
  amount: number;

  @Column({ name: 'reference_number', type: 'varchar', nullable: true })
  referenceNumber: string | null;
}
