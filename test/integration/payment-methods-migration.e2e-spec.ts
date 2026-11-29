import { DataSource } from 'typeorm';
import { CloseCashSessionCommand } from '../../src/modules/sales/application/commands/close-cash-session/close-cash-session.command';
import { CloseCashSessionHandler } from '../../src/modules/sales/application/commands/close-cash-session/close-cash-session.handler';
import { CashRegister } from '../../src/modules/sales/domain/entities/cash-register.entity';
import { CashSession } from '../../src/modules/sales/domain/entities/cash-session.entity';
import { CashSessionStatus } from '../../src/modules/sales/domain/enums/cash-session-status.enum';
import { SeededTenant, seedTenant, startTestDatabase, TestDatabase } from './support/integration-database';

const MIGRATION = 'AddPaymentMethods1794500000000';

/** La migración de métodos de pago conserva los números de caja de lo que ya existía. */
describe('Migración de métodos de pago', () => {
  let database: TestDatabase;
  let db: DataSource;
  let shop: SeededTenant;
  let registerId: string;

  const openSession = async (): Promise<string> =>
    (
      await db.getRepository(CashSession).save(
        db.getRepository(CashSession).create({ branchId: shop.branchId, userId: shop.ownerId, cashRegisterId: registerId, openingBalance: 100, status: CashSessionStatus.OPEN, openedAt: new Date() }),
      )
    ).id;

  /** Inserta como lo hacía la versión anterior: solo el código del método, sin nombre ni tipo. */
  const legacySale = async (sessionId: string, total: number, method: string): Promise<string> => {
    const [sale] = await db.query<Array<{ id: string }>>(
      `INSERT INTO sales (tenant_id, branch_id, cash_session_id, subtotal, total) VALUES ($1, $2, $3, $4, $4) RETURNING id`,
      [shop.tenantId, shop.branchId, sessionId, total],
    );
    await db.query(`INSERT INTO sale_payments (sale_id, payment_method, amount) VALUES ($1, $2, $3)`, [sale.id, method, total]);
    return sale.id;
  };
  const legacyRefund = (sessionId: string, saleId: string, total: number) =>
    db.query(`INSERT INTO refunds (tenant_id, branch_id, sale_id, cash_session_id, total_refunded, reason) VALUES ($1, $2, $3, $4, $5, 'x')`, [shop.tenantId, shop.branchId, saleId, sessionId, total]);

  /** 100 de apertura, 30 en efectivo, 50 con tarjeta y una devolución de 10 de la venta con tarjeta (restaba efectivo). */
  const legacyShift = async (): Promise<string> => {
    const sessionId = await openSession();
    await legacySale(sessionId, 30, 'EFECTIVO');
    await legacyRefund(sessionId, await legacySale(sessionId, 50, 'TARJETA'), 10);
    return sessionId;
  };
  const close = (sessionId: string) => new CloseCashSessionHandler(db.manager).execute(new CloseCashSessionCommand(shop.tenantId, shop.ownerId, sessionId, 120));

  beforeAll(async () => {
    database = await startTestDatabase('payment-migration');
    db = database.db;
    const applied = async () => (await db.query(`SELECT 1 FROM migrations WHERE name = $1`, [MIGRATION])).length > 0;
    for (let undone = 0; undone < 50 && (await applied()); undone++) await db.undoLastMigration();
    shop = await seedTenant(db, 'metodos');
    registerId = (await db.getRepository(CashRegister).save(db.getRepository(CashRegister).create({ tenantId: shop.tenantId, branchId: shop.branchId, name: 'Caja', code: 1 }))).id;
  }, 60000);

  afterAll(async () => {
    await database?.destroy();
  });

  it('crea efectivo y tarjeta en cada tienda, completa lo existente sin tocar sus fechas y el arqueo no cambia', async () => {
    const sessionId = await legacyShift();
    const dates = () => db.query(`SELECT updated_at FROM sale_payments ORDER BY id`);
    const before = await dates();

    await db.runMigrations();

    expect(await db.query(`SELECT code, name, type, sort_order, is_active FROM payment_methods WHERE tenant_id = $1 ORDER BY sort_order`, [shop.tenantId])).toEqual([
      { code: 'EFECTIVO', name: 'Efectivo', type: 'CASH', sort_order: 1, is_active: true },
      { code: 'TARJETA', name: 'Tarjeta', type: 'CARD', sort_order: 2, is_active: true },
    ]);
    expect(await db.query(`SELECT payment_method, payment_method_name, payment_method_type FROM sale_payments ORDER BY amount`)).toEqual([
      { payment_method: 'EFECTIVO', payment_method_name: 'Efectivo', payment_method_type: 'CASH' },
      { payment_method: 'TARJETA', payment_method_name: 'Tarjeta', payment_method_type: 'CARD' },
    ]);
    expect(await db.query(`SELECT payment_method, payment_method_type FROM refunds`)).toEqual([{ payment_method: 'EFECTIVO', payment_method_type: 'CASH' }]);
    expect(await dates()).toEqual(before);
    // 100 + 30 - 10
    await expect(close(sessionId)).resolves.toMatchObject({ expectedBalance: 120, difference: 0 });
  });

  it('lo que escriba una versión anterior después de migrar cuenta igual', async () => {
    const sessionId = await legacyShift();

    await expect(close(sessionId)).resolves.toMatchObject({ expectedBalance: 120, difference: 0 });
  });
});
