export class GetSalesPaginatedQuery {
  constructor(
    public readonly tenantId: string,
    public readonly startDateStr?: string,
    public readonly endDateStr?: string,
    public readonly page = 1,
    public readonly limit = 10,
    public readonly branchId?: string,
    public readonly userId?: string,
    public readonly isOwner?: boolean,
    /** Solo las ventas cobradas (en todo o en parte) con este método. */
    public readonly paymentMethod?: string,
  ) {}
}
