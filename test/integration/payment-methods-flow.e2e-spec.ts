// El entorno se fija antes de cargar AppModule (ver http-test-env)
import { httpDatabaseName, onboardingKey, run } from './support/http-test-env';
import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import request, { Response } from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { CASHIER_PERMISSIONS } from '../../src/modules/auth/domain/default-roles';
import { startTestDatabase, TestDatabase } from './support/integration-database';

interface Method {
  id: string;
  code: string;
  name: string;
  type: string;
  requiresReference: boolean;
  isActive: boolean;
  sortOrder: number;
}

interface SessionDetails {
  session: { expectedBalance: number; difference: number | null };
  kpis: {
    cashSales: number;
    cardSales: number;
    totalRefunds: number;
    cashRefunds: number;
    methods: Array<{ code: string; name: string; type: string; sales: number; refunds: number }>;
  };
}

/** Métodos de pago por tienda: solo el efectivo entra a la caja, también al devolver. */
describe('API de métodos de pago', () => {
  const clientIp = `10.${parseInt(run.slice(0, 2), 16)}.${parseInt(run.slice(2, 4), 16)}.${parseInt(run.slice(4, 6), 16)}`;
  const password = 'clave-segura-123';
  const slug = `tienda-pagos-${run}`;

  let database: TestDatabase;
  let app: NestExpressApplication;
  let ownerToken: string;
  let cashierToken: string;
  let branchId: string;
  let registerId: string;
  let variantId: string;
  let sessionId: string;
  let transferId: string;
  let transferSale: { id: string; invoiceNumber: string };

  const api = (method: 'get' | 'post' | 'put', path: string, token = ownerToken) => {
    const call = request(app.getHttpServer())[method](path).set('X-Forwarded-For', clientIp);
    return token ? call.set('Authorization', `Bearer ${token}`) : call;
  };
  const ok = async <T>(path: string, body: object, token = ownerToken): Promise<T> => {
    const response = await api('post', path, token).send(body);
    expect([200, 201]).toContain(response.status);
    return response.body as T;
  };
  const expectError = (response: Response, status: number, code: string) => {
    expect(response.body).toMatchObject({ statusCode: status, code });
  };
  const methods = async (token = ownerToken) => (await api('get', '/payment-methods', token)).body as Method[];
  const byCode = async (code: string) => (await methods()).find((method) => method.code === code) as Method;

  const saleBody = (payments: Array<{ paymentMethod: string; amount: number; referenceNumber?: string }>, quantity = 1) => ({
    branchId,
    cashSessionId: sessionId,
    items: [{ variantId, quantity, price: 10 }],
    payments,
  });
  const sell = (payments: Array<{ paymentMethod: string; amount: number; referenceNumber?: string }>, quantity = 1) =>
    api('post', '/sales').send(saleBody(payments, quantity));
  const refund = (saleId: string, quantity: number, paymentMethod?: string) =>
    api('post', '/sales/refunds').send({ branchId, saleId, cashSessionId: sessionId, reason: 'prueba', items: [{ variantId, quantity }], paymentMethod });
  const details = async () => (await api('get', `/sales/cash-sessions/${sessionId}/details`)).body as SessionDetails;

  beforeAll(async () => {
    database = await startTestDatabase('payments', httpDatabaseName);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configureApp(app);
    await app.init();

    const onboard = await api('post', '/auth/onboard', '')
      .set('x-onboarding-key', onboardingKey)
      .send({
        tenantName: 'Tienda Pagos', slug, ruc: `09${run}00000`.slice(0, 13).padEnd(13, '0'), country: 'EC', currencyCode: 'USD', currencySymbol: '$',
        timezone: 'America/Guayaquil', adminName: 'Dueña', username: 'duena', password, branchName: 'Matriz', branchAddress: 'Centro',
      });
    expect(onboard.status).toBe(201);
    branchId = (onboard.body as { branch: { id: string } }).branch.id;
    ownerToken = (await ok<{ accessToken: string }>('/auth/login', { email: 'duena', password, tenantSlug: slug }, '')).accessToken;

    registerId = (await ok<{ id: string }>('/cash-registers', { branchId, name: 'Caja 1' })).id;
    const product = await ok<{ variants: Array<{ id: string }> }>('/products/simple', {
      name: 'Gorra', description: 'x', sku: 'PAGO-1', purchasePrice: 2, salePrice: 10, stocks: [{ branchId, quantity: 100 }],
    });
    variantId = product.variants[0].id;
    sessionId = (await ok<{ id: string }>('/sales/cash-sessions/open', { branchId, cashRegisterId: registerId, openingBalance: 50 })).id;

    const role = await ok<{ id: string }>('/roles', { name: 'Cajero pagos', permissions: CASHIER_PERMISSIONS });
    await ok('/users', { name: 'cajera', username: 'cajera', password, roleId: role.id, branchIds: [branchId] });
    cashierToken = (await ok<{ accessToken: string }>('/auth/login', { email: 'cajera', password, tenantSlug: slug }, '')).accessToken;
  }, 90000);

  afterAll(async () => {
    await app?.close();
    await database?.destroy();
  });

  describe('administrar', () => {
    it('una tienda nueva empieza con efectivo y tarjeta', async () => {
      expect(await methods()).toMatchObject([
        { code: 'EFECTIVO', name: 'Efectivo', type: 'CASH', requiresReference: false, isActive: true },
        { code: 'TARJETA', name: 'Tarjeta', type: 'CARD', requiresReference: false, isActive: true },
      ]);
    });

    it('se crea uno nuevo con su código estable y al final de la lista', async () => {
      const created = await ok<Method>('/payment-methods', { name: '  De Una ', type: 'TRANSFER', requiresReference: true });

      expect(created).toMatchObject({ code: 'DE_UNA', name: 'De Una', type: 'TRANSFER', requiresReference: true, isActive: true });
      expect((await methods()).map((method) => method.code)).toEqual(['EFECTIVO', 'TARJETA', 'DE_UNA']);
      transferId = created.id;
    });

    it('no admite nombres repetidos, otro efectivo ni un tipo inventado', async () => {
      expectError(await api('post', '/payment-methods').send({ name: 'de una', type: 'OTHER' }), 409, 'PAYMENT_METHOD_NAME_TAKEN');
      expectError(await api('post', '/payment-methods').send({ name: 'Caja chica', type: 'CASH' }), 400, 'VALIDATION_FAILED');
      expectError(await api('post', '/payment-methods').send({ name: 'Raro', type: 'CRIPTO' }), 400, 'VALIDATION_FAILED');
      expectError(await api('post', '/payment-methods').send({ name: '   ', type: 'OTHER' }), 400, 'VALIDATION_FAILED');
    });

    it('renombrar no cambia el código ni el tipo', async () => {
      const response = await api('put', `/payment-methods/${transferId}`).send({ name: 'Transferencia DeUna' });

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ code: 'DE_UNA', name: 'Transferencia DeUna', type: 'TRANSFER' });
    });

    it('el efectivo se puede renombrar, pero no desactivar ni pedir referencia', async () => {
      const cash = await byCode('EFECTIVO');

      expectError(await api('put', `/payment-methods/${cash.id}`).send({ isActive: false }), 400, 'PAYMENT_METHOD_LOCKED');
      expectError(await api('put', `/payment-methods/${cash.id}`).send({ requiresReference: true }), 400, 'PAYMENT_METHOD_LOCKED');
      expect((await api('put', `/payment-methods/${cash.id}`).send({ name: 'Contado' })).status).toBe(200);
      await api('put', `/payment-methods/${cash.id}`).send({ name: 'Efectivo' });
    });

    it('se ordenan con la lista completa', async () => {
      const [cash, card, transfer] = await methods();

      expectError(await api('put', '/payment-methods/order').send({ ids: [transfer.id, cash.id] }), 409, 'PAYMENT_METHOD_ORDER_STALE');
      expect((await api('put', '/payment-methods/order').send({ ids: [cash.id, transfer.id, card.id] })).status).toBe(200);
      expect((await methods()).map((method) => method.code)).toEqual(['EFECTIVO', 'DE_UNA', 'TARJETA']);
    });

    it('el cajero los ve para cobrar, pero no los administra', async () => {
      expect(await methods(cashierToken)).toHaveLength(3);
      expectError(await api('post', '/payment-methods', cashierToken).send({ name: 'Otro', type: 'OTHER' }), 403, 'PERMISSION_DENIED');
      expectError(await api('put', `/payment-methods/${transferId}`, cashierToken).send({ isActive: false }), 403, 'PERMISSION_DENIED');
      expectError(await api('put', '/payment-methods/order', cashierToken).send({ ids: [transferId] }), 403, 'PERMISSION_DENIED');
    });
  });

  describe('cobrar, devolver y cerrar', () => {
    it('pide la referencia cuando el método la exige', async () => {
      expectError(await sell([{ paymentMethod: 'DE_UNA', amount: 10 }]), 400, 'PAYMENT_REFERENCE_REQUIRED');
      expectError(await sell([{ paymentMethod: 'DE_UNA', amount: 10, referenceNumber: '   ' }]), 400, 'PAYMENT_REFERENCE_REQUIRED');
    });

    it('rechaza un método que la tienda no tiene', async () => {
      expectError(await sell([{ paymentMethod: 'BITCOIN', amount: 10 }]), 400, 'PAYMENT_METHOD_NOT_FOUND');
    });

    it('vende en efectivo (20), tarjeta (10) y transferencia (30): solo el efectivo entra a la caja', async () => {
      expect((await sell([{ paymentMethod: 'EFECTIVO', amount: 20 }], 2)).status).toBe(201);
      expect((await sell([{ paymentMethod: 'TARJETA', amount: 10 }])).status).toBe(201);
      const response = await sell([{ paymentMethod: 'DE_UNA', amount: 30, referenceNumber: ' 889911 ' }], 3);
      expect(response.status).toBe(201);
      transferSale = response.body as { id: string; invoiceNumber: string };

      const found = (await api('get', `/sales/invoice/${transferSale.invoiceNumber}`)).body as { payments: object[] };
      expect(found.payments).toMatchObject([{ paymentMethod: 'DE_UNA', paymentMethodName: 'Transferencia DeUna', paymentMethodType: 'TRANSFER', referenceNumber: '889911', amount: 30 }]);

      const summary = await details();
      expect(summary.session.expectedBalance).toBe(70);
      expect(summary.kpis).toMatchObject({ cashSales: 20, cardSales: 10 });
      expect(summary.kpis.methods).toEqual([
        { code: 'EFECTIVO', name: 'Efectivo', type: 'CASH', sales: 20, refunds: 0 },
        { code: 'TARJETA', name: 'Tarjeta', type: 'CARD', sales: 10, refunds: 0 },
        { code: 'DE_UNA', name: 'Transferencia DeUna', type: 'TRANSFER', sales: 30, refunds: 0 },
      ]);
    });

    it('devolver por transferencia no saca dinero de la caja', async () => {
      const response = await refund(transferSale.id, 1, 'DE_UNA');

      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({ paymentMethod: 'DE_UNA', paymentMethodType: 'TRANSFER' });
      const summary = await details();
      expect(summary.session.expectedBalance).toBe(70);
      expect(summary.kpis).toMatchObject({ totalRefunds: 10, cashRefunds: 0 });
    });

    it('sin indicar método (aplicaciones anteriores) la devolución sale en efectivo', async () => {
      const response = await refund(transferSale.id, 1);

      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({ paymentMethod: 'EFECTIVO', paymentMethodType: 'CASH' });
      expect((await details()).session.expectedBalance).toBe(60);
    });

    it('un método desactivado no cobra, pero sí devuelve las ventas que se hicieron con él', async () => {
      await api('put', `/payment-methods/${transferId}`).send({ isActive: false });

      expectError(await sell([{ paymentMethod: 'DE_UNA', amount: 10, referenceNumber: '1' }]), 400, 'PAYMENT_METHOD_INACTIVE');
      const cashSale = (await sell([{ paymentMethod: 'EFECTIVO', amount: 10 }])).body as { id: string };
      expectError(await refund(cashSale.id, 1, 'DE_UNA'), 400, 'PAYMENT_METHOD_INACTIVE');
      expect((await refund(transferSale.id, 1, 'DE_UNA')).status).toBe(201);
    });

    it('efectivo y tarjeta se aceptan aunque la tienda los oculte: la app instalada solo conoce esos', async () => {
      const card = await byCode('TARJETA');
      await api('put', `/payment-methods/${card.id}`).send({ isActive: false });

      expect((await sell([{ paymentMethod: 'TARJETA', amount: 10 }])).status).toBe(201);
      await api('put', `/payment-methods/${card.id}`).send({ isActive: true });
    });

    it('una venta hecha sin conexión se registra aunque el método ya esté desactivado o falte la referencia', async () => {
      const response = await api('post', '/sales/offline').send({
        ...saleBody([{ paymentMethod: 'DE_UNA', amount: 10 }]),
        clientRequestId: '3f0f5a2e-1111-4c7b-9d55-000000000001',
        occurredAt: new Date().toISOString(),
        offlineReference: 'OFF-PAGOS-1',
      });

      expect(response.status).toBe(201);
    });

    it('renombrar un método no cambia el nombre en lo ya vendido', async () => {
      await api('put', `/payment-methods/${transferId}`).send({ name: 'Otro nombre' });

      const found = (await api('get', `/sales/invoice/${transferSale.invoiceNumber}`)).body as { payments: object[] };
      expect(found.payments).toMatchObject([{ paymentMethodName: 'Transferencia DeUna' }]);
    });

    it('el cierre espera solo el efectivo y el detalle conserva el arqueo', async () => {
      // 50 de apertura + 20 + 10 en efectivo - 10 devueltos en efectivo
      const response = await api('post', `/sales/cash-sessions/${sessionId}/close`).send({ closingBalance: 70 });

      expect(response.status).toBeLessThan(300);
      expect(response.body).toMatchObject({ expectedBalance: 70, difference: 0 });
      expect((await details()).session).toMatchObject({ expectedBalance: 70, difference: 0 });
    });

    it('la lista de ventas se filtra por método, contando cada venta una vez', async () => {
      const list = async (method?: string) => {
        const response = await api('get', `/sales/paginated?limit=50${method ? `&paymentMethod=${method}` : ''}`);
        expect(response.status).toBe(200);
        return response.body as { data: Array<{ invoiceNumber: string }>; meta: { total: number } };
      };

      expect((await list()).meta.total).toBe(6);
      expect((await list('DE_UNA')).meta.total).toBe(2);
      expect((await list('TARJETA')).meta.total).toBe(2);
      expect((await list('NADA')).data).toEqual([]);
    });

    it('el panel reparte por método lo cobrado menos lo devuelto', async () => {
      const response = await api('get', '/dashboard/metrics');

      const { paymentMethods } = response.body as { paymentMethods: { total: number; cash: { amount: number }; card: { amount: number }; methods: Array<{ code: string; amount: number }> } };
      // Cobrado: 30 en efectivo, 20 con tarjeta y 40 por transferencia; devuelto: 10 en efectivo y 20 por transferencia
      expect(paymentMethods).toMatchObject({ total: 60, cash: { amount: 20 }, card: { amount: 20 } });
      expect(paymentMethods.methods.map((method) => [method.code, method.amount])).toEqual([['EFECTIVO', 20], ['TARJETA', 20], ['DE_UNA', 20]]);
    });
  });
});
