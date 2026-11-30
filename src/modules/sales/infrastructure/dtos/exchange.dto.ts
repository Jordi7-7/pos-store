import { ArrayMaxSize, ArrayMinSize, IsArray, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, Matches, MaxLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { RefundItemDto } from './process-refund.dto';
import { SaleItemDto } from './process-sale.dto';

/** Qué se devuelve y qué se lleva. */
export class QuoteExchangeDto {
  @IsUUID()
  branchId: string;

  @IsUUID()
  originalSaleId: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => RefundItemDto)
  returned: RefundItemDto[];

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => SaleItemDto)
  newItems: SaleItemDto[];
}

export class CreateExchangeDto extends QuoteExchangeDto {
  @IsUUID()
  cashSessionId: string;

  /** La diferencia mostrada al cliente (positiva si paga), tal como la dio la cotización. */
  @IsNumber()
  expectedDifference: number;

  /** Idempotencia: un valor único por intento (UUID u otro texto de 8 a 64 caracteres). */
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{8,64}$/, { message: 'clientRequestId debe tener de 8 a 64 caracteres (letras, números, guion o guion bajo).' })
  clientRequestId: string;

  @IsString()
  @IsOptional()
  @MaxLength(255)
  reason?: string;

  /** Código del método de la diferencia; sin él, efectivo. */
  @IsString()
  @IsOptional()
  @IsNotEmpty()
  @MaxLength(40)
  paymentMethod?: string;

  @IsString()
  @IsOptional()
  @MaxLength(100)
  referenceNumber?: string;
}
