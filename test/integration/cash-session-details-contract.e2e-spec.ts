import { DataSource } from 'typeorm';
import { GetCashSessionDetailsHandler } from '../../src/modules/sales/application/queries/get-cash-session-details/get-cash-session-details.handler';
import { GetCashSessionDetailsQuery } from '../../src/modules/sales/application/queries/get-cash-session-details/get-cash-session-details.query';
import { CashRegister } from '../../src/modules/sales/domain/entities/cash-register.entity';
import { CashSession } from '../../src/modules/sales/domain/entities/cash-session.entity';
import { Expense } from '../../src/modules/sales/domain/entities/expense.entity';
import { Refund } from '../../src/modules/sales/domain/entities/refund.entity';
import { Sale } from '../../src/modules/sales/domain/entities/sale.entity';
import { CashSessionStatus } from '../../src/modules/sales/domain/enums/cash-session-status.enum';
import { redisStub, seedTenant, SeededTenant, startTestDatabase, TestDatabase } from './support/integration-database';

interface Detail {
  session: Record<string, unknown>;
  kpis: Record<string, unknown>;
  sales: Array<{ items: Array<{ id: string; variant: { attributeValues: Array<{ value: string }> } }>; payments: Array<{ id: string }> }>;
  expenses: unknown[];
  refunds: Array<{ items: Array<{ id: string }> }>;
}

/**
 * Lo que recibe la web y el móvil al abrir el detalle de un turno, campo por campo: incluye lo que ya se borró
 * (un producto o un usuario siguen apareciendo en sus ventas) y datos escritos por versiones anteriores.
 */
describe('Detalle de un turno de caja: contrato completo de la respuesta', () => {
  let database: TestDatabase;
  let db: DataSource;
  let shop: SeededTenant;
  let sessionId: string;
  const ids: Record<string, string> = {};
  const at = (time: string) => `2026-03-10T${time}:00.000Z`;

  /** Inserta una fila y recuerda su id con el nombre dado. */
  const insert = async (name: string, table: string, row: Record<string, unknown>): Promise<string> => {
    const columns = Object.keys(row);
    const [created] = await db.query<Array<{ id: string }>>(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map((_, index) => `$${index + 1}`).join(', ')}) RETURNING id`,
      Object.values(row),
    );
    ids[name] = created.id;
    return created.id;
  };

  const variant = async (name: string, sku: string, productName: string, deletedAt: string | null = null) => {
    const productId = await insert(`${name}:product`, 'products', { tenant_id: shop.tenantId, name: productName, description: '', deleted_at: deletedAt });
    return insert(name, 'product_variants', { tenant_id: shop.tenantId, product_id: productId, sku, barcode: sku, purchase_price: 4, sale_price: 10, deleted_at: deletedAt });
  };

  const option = async (variantId: string, attribute: string, value: string, deletedAt: string | null = null) => {
    const attributeId = await insert(`${attribute}:${value}:attribute`, 'attributes', { tenant_id: shop.tenantId, name: `${attribute} ${value}` });
    const valueId = await insert(value, 'attribute_values', { attribute_id: attributeId, value, deleted_at: deletedAt });
    await db.query(`INSERT INTO variant_attribute_values (variant_id, attribute_value_id) VALUES ($1, $2)`, [variantId, valueId]);
  };

  const sale = (name: string, time: string, total: number, extra: Record<string, unknown> = {}) =>
    insert(name, 'sales', { tenant_id: shop.tenantId, branch_id: shop.branchId, cash_session_id: sessionId, subtotal: total, total, status: 'COMPLETED', invoice_number: name, created_at: at(time), ...extra });

  const details = async (): Promise<Detail> => {
    const handler = new GetCashSessionDetailsHandler(db.getRepository(CashSession), db.getRepository(Sale), db.getRepository(Expense), db.getRepository(Refund), redisStub);
    const result = await handler.execute(new GetCashSessionDetailsQuery(shop.tenantId, sessionId, shop.ownerId, true));
    // Tal como viaja por HTTP. El orden de líneas, pagos y opciones dentro de su venta no es parte del contrato
    const body = JSON.parse(JSON.stringify(result)) as Detail;
    const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
    for (const entry of body.sales) {
      entry.items.sort(byId);
      entry.payments.sort(byId);
      for (const item of entry.items) item.variant.attributeValues.sort((a, b) => a.value.localeCompare(b.value));
    }
    for (const entry of body.refunds) entry.items.sort(byId);
    return body;
  };
  const sorted = <T extends { id: string }>(rows: T[]): T[] => [...rows].sort((a, b) => a.id.localeCompare(b.id));

  beforeAll(async () => {
    database = await startTestDatabase('session-details');
    db = database.db;
    shop = await seedTenant(db, 'detalle');
    const registerId = (await db.getRepository(CashRegister).save(db.getRepository(CashRegister).create({ tenantId: shop.tenantId, branchId: shop.branchId, name: 'Caja 1', code: 1 }))).id;
    sessionId = (
      await db.getRepository(CashSession).save(
        db.getRepository(CashSession).create({ branchId: shop.branchId, userId: shop.ownerId, cashRegisterId: registerId, openingBalance: 50, status: CashSessionStatus.OPEN, openedAt: new Date(at('08:00')) }),
      )
    ).id;
    ids.register = registerId;
    const otherSessionRegister = (await db.getRepository(CashRegister).save(db.getRepository(CashRegister).create({ tenantId: shop.tenantId, branchId: shop.branchId, name: 'Caja 2', code: 2 }))).id;
    const otherSessionId = (
      await db.getRepository(CashSession).save(
        db.getRepository(CashSession).create({ branchId: shop.branchId, userId: shop.ownerId, cashRegisterId: otherSessionRegister, openingBalance: 0, status: CashSessionStatus.OPEN, openedAt: new Date(at('08:00')) }),
      )
    ).id;

    const shirt = await variant('shirt', 'CAM-R-M', 'Camisa');
    await option(shirt, 'Color', 'Rojo');
    await option(shirt, 'Talla', 'M');
    await option(shirt, 'Corte', 'Retirado', at('07:00'));
    const old = await variant('old', 'VIEJO-1', 'Producto retirado', at('07:00'));

    const former = await insert('former', 'users', { tenant_id: shop.tenantId, name: 'Ex cajera', username: 'excajera', password: 'x', deleted_at: at('07:00') });
    const client = await insert('client', 'customers', { tenant_id: shop.tenantId, name: 'Ana Pérez', identity_number: '0912345678' });

    // Venta con descuentos, dos líneas (una de un producto ya borrado) y pago mixto, de una cajera que ya no está
    const full = await sale('A', '10:00', 22, { customer_id: client, user_id: former, subtotal: 25, discount_type: 'PERCENTAGE', discount_rate: 10, items_discount_amount: 1, global_discount_amount: 2, discount_amount: 3 });
    await insert('A1', 'sale_items', { sale_id: full, variant_id: shirt, quantity: 2, price: 10, cost: 4, subtotal: 20, total: 17.2, discount_type: 'FIXED', discount_rate: 1, discount_amount: 1, global_discount_amount: 1.8 });
    await insert('A2', 'sale_items', { sale_id: full, variant_id: old, quantity: 1, price: 5, cost: 2, subtotal: 5, total: 4.8, discount_amount: 0, global_discount_amount: 0.2 });
    await insert('PA1', 'sale_payments', { sale_id: full, payment_method: 'EFECTIVO', payment_method_name: 'Efectivo', payment_method_type: 'CASH', amount: 12 });
    await insert('PA2', 'sale_payments', { sale_id: full, payment_method: 'TARJETA', payment_method_name: 'Tarjeta Visa', payment_method_type: 'CARD', amount: 10, reference_number: 'AUT-77' });
    // Venta sin comprador ni cajero, con un pago guardado por una versión anterior
    const legacy = await sale('B', '11:00', 10);
    await insert('B1', 'sale_items', { sale_id: legacy, variant_id: shirt, quantity: 1, price: 10, cost: 4, subtotal: 10, total: 10 });
    await insert('PB', 'sale_payments', { sale_id: legacy, payment_method: 'TARJETA', amount: 10 });
    // Venta antigua sin líneas ni pagos
    await sale('C', '09:00', 7);
    // De otro turno: no aparece
    const elsewhere = await sale('Z', '12:00', 99, { cash_session_id: otherSessionId });
    await insert('Z1', 'sale_items', { sale_id: elsewhere, variant_id: shirt, quantity: 9, price: 11, cost: 4, subtotal: 99, total: 99 });

    const legacyRefund = await insert('R1', 'refunds', { tenant_id: shop.tenantId, branch_id: shop.branchId, sale_id: full, cash_session_id: sessionId, total_refunded: 4.8, reason: 'defecto', user_id: former, created_at: at('13:00') });
    await insert('R1a', 'refund_items', { refund_id: legacyRefund, variant_id: old, quantity: 1, price_refunded: 4.8 });
    const cardRefund = await insert('R2', 'refunds', { tenant_id: shop.tenantId, branch_id: shop.branchId, sale_id: legacy, cash_session_id: sessionId, total_refunded: 10, reason: 'cambio', payment_method: 'TARJETA', payment_method_name: 'Tarjeta', payment_method_type: 'CARD', created_at: at('14:00') });
    await insert('R2a', 'refund_items', { refund_id: cardRefund, variant_id: shirt, quantity: 1, price_refunded: 10 });

    const expense = (name: string, time: string, extra: Record<string, unknown>) =>
      insert(name, 'expenses', { tenant_id: shop.tenantId, branch_id: shop.branchId, cash_session_id: sessionId, description: name, amount: 3, category: 'OTROS', created_at: at(time), ...extra });
    await expense('E1', '10:30', { user_id: shop.ownerId });
    await expense('E2', '11:30', { user_id: former });
    await expense('E3', '12:30', { user_id: shop.ownerId, deleted_at: at('12:31') });
  }, 60000);

  afterAll(async () => {
    await database?.destroy();
  });

  it('encabezado y cifras del arqueo', async () => {
    const body = await details();

    expect(body.session).toEqual({
      id: sessionId,
      status: 'OPEN',
      openedAt: at('08:00'),
      closedAt: null,
      branch: { id: shop.branchId, name: 'Matriz', address: 'Centro' },
      cashRegister: { id: ids.register, name: 'Caja 1', code: 1 },
      user: { id: shop.ownerId, name: 'Dueño' },
      openingBalance: 50,
      closingBalance: null,
      // 50 + (12 + 7 en efectivo) - 6 de gastos - 4.80 devueltos en efectivo
      expectedBalance: 58.2,
      difference: null,
    });
    expect(body.kpis).toEqual({
      grossSales: 39,
      netSales: 24.2,
      cashSales: 19,
      cardSales: 20,
      totalExpenses: 6,
      totalRefunds: 14.8,
      cashRefunds: 4.8,
      methods: [
        { code: 'EFECTIVO', name: 'Efectivo', type: 'CASH', sales: 19, refunds: 4.8 },
        expect.objectContaining({ code: 'TARJETA', type: 'CARD', sales: 20, refunds: 10 }),
      ],
      exchanges: { count: 0, charged: 0, returned: 0 },
      salesCount: 3,
      expensesCount: 2,
      refundsCount: 2,
    });
  });

  it('ventas de la más reciente a la más antigua, con sus líneas, opciones y pagos', async () => {
    const { sales } = await details();
    const shirt = (attributeValues: unknown) => ({ id: ids.shirt, sku: 'CAM-R-M', product: { id: ids['shirt:product'], name: 'Camisa' }, attributeValues });
    const shirtOptions = [
      { id: ids.M, value: 'M' },
      { id: ids.Retirado, value: 'Retirado' },
      { id: ids.Rojo, value: 'Rojo' },
    ];

    expect(sales).toEqual([
      {
        id: ids.B,
        units: { sold: 1, exchanged: 0, returned: 0 },
        fromExchange: false,
        invoiceNumber: 'B',
        subtotal: 10,
        total: 10,
        discountAmount: 0,
        itemsDiscountAmount: 0,
        globalDiscountAmount: 0,
        discountType: null,
        discountRate: null,
        status: 'COMPLETED',
        createdAt: at('11:00'),
        customerName: 'CONSUMIDOR FINAL',
        userName: 'Sin especificar',
        totalItems: 1,
        paymentMethod: 'TARJETA',
        payments: [{ id: ids.PB, paymentMethod: 'TARJETA', paymentMethodName: 'Tarjeta', paymentMethodType: 'CARD', amount: 10, referenceNumber: null }],
        items: [
          { id: ids.B1, variantId: ids.shirt, variant: shirt(shirtOptions), quantity: 1, price: 10, discountType: null, discountRate: null, discountAmount: 0, globalDiscountAmount: 0, subtotal: 10, total: 10 },
        ],
      },
      {
        id: ids.A,
        units: { sold: 3, exchanged: 0, returned: 0 },
        fromExchange: false,
        invoiceNumber: 'A',
        subtotal: 25,
        total: 22,
        discountAmount: 3,
        itemsDiscountAmount: 1,
        globalDiscountAmount: 2,
        discountType: 'PERCENTAGE',
        discountRate: 10,
        status: 'COMPLETED',
        createdAt: at('10:00'),
        customerName: 'Ana Pérez',
        userName: 'Ex cajera',
        totalItems: 3,
        paymentMethod: expect.stringMatching(/^(EFECTIVO|TARJETA)$/),
        payments: sorted([
          { id: ids.PA1, paymentMethod: 'EFECTIVO', paymentMethodName: 'Efectivo', paymentMethodType: 'CASH', amount: 12, referenceNumber: null },
          { id: ids.PA2, paymentMethod: 'TARJETA', paymentMethodName: 'Tarjeta Visa', paymentMethodType: 'CARD', amount: 10, referenceNumber: 'AUT-77' },
        ]),
        items: sorted([
          { id: ids.A1, variantId: ids.shirt, variant: shirt(shirtOptions), quantity: 2, price: 10, discountType: 'FIXED', discountRate: 1, discountAmount: 1, globalDiscountAmount: 1.8, subtotal: 20, total: 17.2 },
          {
            id: ids.A2,
            variantId: ids.old,
            variant: { id: ids.old, sku: 'VIEJO-1', product: { id: ids['old:product'], name: 'Producto retirado' }, attributeValues: [] },
            quantity: 1,
            price: 5,
            discountType: null,
            discountRate: null,
            discountAmount: 0,
            globalDiscountAmount: 0.2,
            subtotal: 5,
            total: 4.8,
          },
        ]),
        user: { id: ids.former, name: 'Ex cajera' },
        customer: { id: ids.client, name: 'Ana Pérez', identityNumber: '0912345678' },
      },
      {
        id: ids.C,
        units: { sold: 0, exchanged: 0, returned: 0 },
        fromExchange: false,
        invoiceNumber: 'C',
        subtotal: 7,
        total: 7,
        discountAmount: 0,
        itemsDiscountAmount: 0,
        globalDiscountAmount: 0,
        discountType: null,
        discountRate: null,
        status: 'COMPLETED',
        createdAt: at('09:00'),
        customerName: 'CONSUMIDOR FINAL',
        userName: 'Sin especificar',
        totalItems: 0,
        paymentMethod: 'EFECTIVO',
        payments: [],
        items: [],
      },
    ]);
  });

  it('gastos (sin los borrados) y devoluciones con lo devuelto', async () => {
    const { expenses, refunds } = await details();

    expect(expenses).toEqual([
      { id: ids.E2, description: 'E2', amount: 3, category: 'OTROS', createdAt: at('11:30'), userName: 'Sin especificar' },
      { id: ids.E1, description: 'E1', amount: 3, category: 'OTROS', createdAt: at('10:30'), userName: 'Dueño' },
    ]);
    expect(refunds).toEqual([
      {
        id: ids.R2,
        reason: 'cambio',
        totalRefunded: 10,
        paymentMethod: 'TARJETA',
        paymentMethodName: 'Tarjeta',
        paymentMethodType: 'CARD',
        createdAt: at('14:00'),
        userName: 'Sin especificar',
        sale: { id: ids.B, invoiceNumber: 'B' },
        items: [{ id: ids.R2a, variant: { id: ids.shirt, sku: 'CAM-R-M', product: { id: ids['shirt:product'], name: 'Camisa' } }, quantity: 1, priceRefunded: 10, amountRefunded: null }],
      },
      {
        id: ids.R1,
        reason: 'defecto',
        totalRefunded: 4.8,
        paymentMethod: 'EFECTIVO',
        paymentMethodName: 'Efectivo',
        paymentMethodType: 'CASH',
        createdAt: at('13:00'),
        userName: 'Ex cajera',
        sale: { id: ids.A, invoiceNumber: 'A' },
        items: [{ id: ids.R1a, variant: { id: ids.old, sku: 'VIEJO-1', product: { id: ids['old:product'], name: 'Producto retirado' } }, quantity: 1, priceRefunded: 4.8, amountRefunded: null }],
      },
    ]);
  });
});
