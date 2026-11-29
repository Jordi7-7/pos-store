/** Qué es un método de pago. Solo `CASH` entra a la caja (cuenta en el arqueo) y permite dar vuelto. */
export enum PaymentMethodType {
  CASH = 'CASH',
  CARD = 'CARD',
  TRANSFER = 'TRANSFER',
  OTHER = 'OTHER',
}
