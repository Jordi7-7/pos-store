export class ReorderPaymentMethodsCommand {
  constructor(
    public readonly tenantId: string,
    public readonly ids: string[],
  ) {}
}
