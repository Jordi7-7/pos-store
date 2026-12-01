import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsEnum, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { blankToUndefined } from '../../../../common/utils/query-values';
import { PhotoPresenceFilter, StockPhotoFilter } from '../../domain/stock-photos';

/** `categoryIds=a,b` (o repetido) a una lista; vacío = sin filtro. */
function toIdList(value: unknown): unknown {
  const items = (Array.isArray(value) ? value : [value])
    .flatMap((item: unknown) => (typeof item === 'string' ? item.split(',') : [item]))
    .map(blankToUndefined)
    .filter((item) => item !== undefined);
  return items.length > 0 ? items : undefined;
}

export class GetStockPhotosDto {
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number;

  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  limit?: number;

  @Transform(({ value }: { value: unknown }) => blankToUndefined(value))
  @IsOptional()
  @IsUUID()
  branchId?: string;

  @Transform(({ value }: { value: unknown }) => toIdList(value))
  @IsOptional()
  @ArrayMaxSize(100)
  @IsUUID(undefined, { each: true })
  categoryIds?: string[];

  @Transform(({ value }: { value: unknown }) => blankToUndefined(value))
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsEnum(StockPhotoFilter)
  stockFilter?: StockPhotoFilter;

  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100000)
  lowStockMax?: number;

  @IsOptional()
  @IsEnum(PhotoPresenceFilter)
  photoFilter?: PhotoPresenceFilter;
}
