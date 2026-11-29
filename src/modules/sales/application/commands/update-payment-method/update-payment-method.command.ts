export class UpdatePaymentMethodCommand {
  constructor(
    public readonly tenantId: string,
    public readonly id: string,
    public readonly name?: string,
    public readonly requiresReference?: boolean,
    public readonly isActive?: boolean,
  ) {}
}
