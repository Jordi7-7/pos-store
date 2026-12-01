export class GetProductPhotoQuery {
  constructor(
    public readonly tenantId: string,
    public readonly imageId: string,
  ) {}
}
