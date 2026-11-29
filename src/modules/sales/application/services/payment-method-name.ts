import { HttpStatus } from '@nestjs/common';
import { AppException } from '../../../../common/errors/app.exception';
import { ErrorCode } from '../../../../common/errors/error-codes';

export const paymentMethodNameTaken = (name: string, status: HttpStatus = HttpStatus.CONFLICT): AppException =>
  new AppException(ErrorCode.PaymentMethodNameTaken, `Ya existe un método de pago llamado "${name}".`, status, { name });

/** El nombre no se repite entre los métodos de la tienda, sin distinguir mayúsculas. */
export function assertPaymentMethodNameFree(methods: ReadonlyArray<{ id: string; name: string }>, name: string, exceptId?: string): void {
  if (methods.some((method) => method.id !== exceptId && method.name.toLowerCase() === name.toLowerCase())) throw paymentMethodNameTaken(name);
}
