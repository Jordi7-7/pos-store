import { IsOptional, IsUUID, IsNotEmpty, IsArray, ValidateNested, IsNumber, Min, IsString, MaxLength, Matches } from 'class-validator';
import { Type } from 'class-transformer';

export class RefundItemDto {
  @IsUUID()
  @IsNotEmpty()
  variantId: string;

  /** Línea exacta de la venta a devolver. Sin ella se consumen las líneas de la variante en orden. */
  @IsOptional()
  @IsUUID()
  saleItemId?: string;

  @IsNumber()
  @Min(1)
  quantity: number;
}

export class ProcessRefundDto {
  @IsUUID()
  @IsNotEmpty()
  branchId: string;

  @IsUUID()
  @IsNotEmpty()
  saleId: string;

  @IsUUID()
  @IsNotEmpty()
  cashSessionId: string;

  @IsString()
  @IsNotEmpty()
  reason: string;

  /** Código del método con el que se devuelve el dinero; sin él, efectivo. */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  paymentMethod?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RefundItemDto)
  items: RefundItemDto[];

  /** Idempotencia: un valor único por intento (UUID u otro texto de 8 a 64 caracteres). */
  @IsString()
  @IsOptional()
  @Matches(/^[A-Za-z0-9_-]{8,64}$/, { message: 'clientRequestId debe tener de 8 a 64 caracteres (letras, números, guion o guion bajo).' })
  clientRequestId?: string;
}
