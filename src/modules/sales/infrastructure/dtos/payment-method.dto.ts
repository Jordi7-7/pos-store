import { Transform } from 'class-transformer';
import { ArrayNotEmpty, IsArray, IsBoolean, IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { PaymentMethodType } from '../../domain/enums/payment-method-type.enum';
import { CREATABLE_PAYMENT_METHOD_TYPES, MAX_PAYMENT_METHOD_NAME } from '../../domain/services/payment-method-rules';

const trimmed = ({ value }: { value: unknown }): unknown => (typeof value === 'string' ? value.trim() : value);

export class CreatePaymentMethodDto {
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_PAYMENT_METHOD_NAME)
  name: string;

  @IsIn(CREATABLE_PAYMENT_METHOD_TYPES)
  type: PaymentMethodType;

  @IsOptional()
  @IsBoolean()
  requiresReference?: boolean;
}

export class UpdatePaymentMethodDto {
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_PAYMENT_METHOD_NAME)
  name?: string;

  @IsOptional()
  @IsBoolean()
  requiresReference?: boolean;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class ReorderPaymentMethodsDto {
  @IsArray()
  @ArrayNotEmpty()
  @IsUUID(undefined, { each: true })
  ids: string[];
}
