import { IsString, IsNotEmpty, IsNumber, IsArray, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

export class ValidatePurchaseItemDto {
  @IsString()
  @IsNotEmpty()
  sku: string;

  @IsNumber()
  quantity: number;
}

export class ValidateImportPurchasesDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ValidatePurchaseItemDto)
  items: ValidatePurchaseItemDto[];
}
