import { HttpStatus } from '@nestjs/common';
import { IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { EntityManager } from 'typeorm';
import { GetProductPhotoQuery } from './get-product-photo.query';
import { ProductImage } from '../../../../products/domain/entities/product-image.entity';
import { S3Service, StoredFile } from '../../../../media/services/s3.service';
import { toStorageKey } from '../../../../../common/storage/public-url';
import { AppException } from '../../../../../common/errors/app.exception';
import { ErrorCode } from '../../../../../common/errors/error-codes';

/**
 * Los bytes de una foto de la tienda. La web los necesita para meterla en un PDF o un Excel y no puede pedirlos al
 * almacenamiento (su política de seguridad solo le deja subir). La clave sale de la base, nunca del cliente.
 */
@QueryHandler(GetProductPhotoQuery)
export class GetProductPhotoHandler implements IQueryHandler<GetProductPhotoQuery> {
  constructor(
    private readonly entityManager: EntityManager,
    private readonly s3Service: S3Service,
  ) {}

  async execute(query: GetProductPhotoQuery): Promise<StoredFile> {
    const image = await this.entityManager.getRepository(ProductImage).findOne({ where: { id: query.imageId, tenantId: query.tenantId } });
    const key = image ? toStorageKey(image.url) : null;
    // Una dirección completa que no es de nuestro almacenamiento no se descarga desde el servidor
    const file = key && !/^https?:\/\//i.test(key) ? await this.s3Service.getFile(key) : null;
    if (!file) {
      throw new AppException(ErrorCode.MediaNotFound, 'La foto no existe o ya no está disponible.', HttpStatus.NOT_FOUND);
    }
    return file;
  }
}
