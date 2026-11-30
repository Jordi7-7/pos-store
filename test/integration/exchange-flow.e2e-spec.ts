// El entorno se fija antes de cargar AppModule (ver http-test-env)
import { httpDatabaseName, onboardingKey, run } from './support/http-test-env';
import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import request, { Response } from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { APP_PERMISSIONS } from '../../src/common/enums/permissions.enum';
import { startTestDatabase, TestDatabase } from './support/integration-database';

interface Sale {
  id: string;
  invoiceNumber: string;
}

interface Receipt {
  id: string;
  originalSale: Sale;
  newSale: Sale;
  returned: Array<{ sku: string; quantity: number; amount: number }>;
  returnedTotal: number;
  taken: Array<{ sku: string; quantity: number; price: number; total: number }>;
  newTotal: number;
  difference: number;
}

interface Item {
  sku: string;
  quantity: number;
  price?: number;
  discountAmount?: number;
}

/** Cambio de prenda por la API: una sola operación que une la venta original, la devolución y la venta nueva. */
describe('Cambios de prenda (POST /sales/exchanges)', () => {
  const clientIp = `10.${parseInt(run.slice(0, 2), 16)}.${parseInt(run.slice(2, 4), 16)}.${parseInt(run.slice(4, 6), 16)}`;
  const password = 'clave-segura-123';
  const slug = `tienda-cambios-${run}`;
  /** Precios de catálogo: la camisa (S, M, L) es un solo producto; la chompa y la gorra son otros. */
  const prices: Record<string, number> = { 'CAM-S': 10, 'CAM-M': 10, 'CAM-L': 12, CHOMPA: 25, GORRA: 6 };

  let database: TestDatabase;
  let app: NestExpressApplication;
  let token: string;
  let branchId: string;
  let otherBranchId: string;
  let sessionId: string;
  let bankCode: string;
  const variants: Record<string, string> = {};

  const api = (method: 'get' | 'post', path: string, as = token) => {
    const call = request(app.getHttpServer())[method](path).set('X-Forwarded-For', clientIp);
    return as ? call.set('Authorization', `Bearer ${as}`) : call;
  };
  const created = async <T>(path: string, body: object): Promise<T> => {
    const response = await api('post', path).send(body);
    expect(response.status).toBe(201);
    return response.body as T;
  };
  const line = ({ sku, quantity, price = prices[sku], discountAmount }: Item) => ({ variantId: variants[sku], quantity, price, ...(discountAmount === undefined ? {} : { discountAmount }) });
  const back = (sku: string, quantity = 1) => ({ variantId: variants[sku], quantity });

  const sell = async (items: Item[], options: { discount?: number; method?: string; referenceNumber?: string } = {}): Promise<Sale> => {
    const total = items.reduce((sum, item) => sum + (item.price ?? prices[item.sku]) * item.quantity - (item.discountAmount ?? 0), 0) - (options.discount ?? 0);
    return created<Sale>('/sales', {
      branchId,
      cashSessionId: sessionId,
      items: items.map(line),
      discountAmount: options.discount,
      payments: [{ paymentMethod: options.method ?? 'EFECTIVO', amount: Math.round(total * 100) / 100, referenceNumber: options.referenceNumber }],
    });
  };

  interface Exchange {
    sale: Sale;
    returned: Array<{ variantId: string; quantity: number }>;
    takes: Item[];
    difference: number;
    key?: string;
    paymentMethod?: string;
    referenceNumber?: string;
  }
  const body = ({ sale, returned, takes, difference, key = randomUUID(), paymentMethod, referenceNumber }: Exchange) => ({
    branchId,
    cashSessionId: sessionId,
    originalSaleId: sale.id,
    returned,
    newItems: takes.map(line),
    expectedDifference: difference,
    clientRequestId: key,
    paymentMethod,
    referenceNumber,
  });
  const exchange = (data: Exchange, as = token): Promise<Response> => api('post', '/sales/exchanges', as).send(body(data));
  const exchanged = async (data: Exchange): Promise<Receipt> => {
    const response = await exchange(data);
    expect(response.body).not.toHaveProperty('code');
    expect(response.status).toBe(201);
    return response.body as Receipt;
  };

  const stock = async (sku: string): Promise<number> =>
    Number((await database.db.query<Array<{ quantity: string }>>(`SELECT quantity FROM product_stocks WHERE variant_id = $1 AND branch_id = $2`, [variants[sku], branchId]))[0].quantity);
  const drawer = async (): Promise<number> => ((await api('get', `/sales/cash-sessions/${sessionId}/details`)).body as { session: { expectedBalance: number } }).session.expectedBalance;
  const counts = async () =>
    (await database.db.query<Array<{ sales: number; refunds: number; exchanges: number }>>(
      `SELECT (SELECT COUNT(*)::int FROM sales) AS sales, (SELECT COUNT(*)::int FROM refunds) AS refunds, (SELECT COUNT(*)::int FROM exchanges) AS exchanges`,
    ))[0];
  /** Lo que cambia en la base con una operación (para comprobar que algo no dejó rastro). */
  const snapshot = async () => ({ ...(await counts()), drawer: await drawer(), stockM: await stock('CAM-M'), stockG: await stock('GORRA') });

  const userWith = async (username: string, permissions: string[]): Promise<string> => {
    const role = await created<{ id: string }>('/roles', { name: `Rol ${username}`, permissions });
    await created('/users', { name: username, username, password, roleId: role.id, branchIds: [branchId] });
    const login = await api('post', '/auth/login', '').send({ email: username, password, tenantSlug: slug });
    return (login.body as { accessToken: string }).accessToken;
  };

  beforeAll(async () => {
    database = await startTestDatabase('exchange', httpDatabaseName);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configureApp(app);
    await app.init();

    token = '';
    const onboard = await api('post', '/auth/onboard')
      .set('x-onboarding-key', onboardingKey)
      .send({
        tenantName: 'Tienda Cambios', slug, ruc: `09${run}00000`.slice(0, 13).padEnd(13, '0'), country: 'EC', currencyCode: 'USD', currencySymbol: '$',
        timezone: 'America/Guayaquil', adminName: 'Dueña', username: 'duena', password, branchName: 'Matriz', branchAddress: 'Centro',
      });
    expect(onboard.status).toBe(201);
    branchId = (onboard.body as { branch: { id: string } }).branch.id;
    token = ((await api('post', '/auth/login').send({ email: 'duena', password, tenantSlug: slug })).body as { accessToken: string }).accessToken;
    otherBranchId = (await created<{ id: string }>('/branches', { name: 'Norte', address: 'Calle 2' })).id;

    const size = (await created<{ id: string }>('/products/attributes', { name: 'Talla' })).id;
    const sizes: Record<string, string> = {};
    for (const value of ['S', 'M', 'L']) sizes[value] = (await created<{ id: string }>('/products/attributes/values', { attributeId: size, value })).id;
    await created('/products/variable', {
      name: 'Camisa',
      description: 'Camisa',
      baseSku: 'CAM',
      variants: Object.entries(sizes).map(([value, valueId]) => ({
        sku: `CAM-${value}`, purchasePrice: 4, salePrice: prices[`CAM-${value}`], attributeValues: [{ attributeValueId: valueId }], stocks: [{ branchId, quantity: 200 }],
      })),
    });
    for (const sku of ['CHOMPA', 'GORRA']) {
      await created('/products/simple', { name: sku, description: sku, sku, purchasePrice: 3, salePrice: prices[sku], stocks: [{ branchId, quantity: 200 }] });
    }
    for (const sku of Object.keys(prices)) variants[sku] = ((await api('get', `/products/pos/variant/sku/${sku}?branchId=${branchId}`)).body as Array<{ id: string }>)[0].id;

    await created('/payment-methods', { name: 'Banco', type: 'TRANSFER', requiresReference: true });
    bankCode = ((await api('get', '/payment-methods')).body as Array<{ name: string; code: string }>).find((method) => method.name === 'Banco')!.code;
    const register = await created<{ id: string }>('/cash-registers', { branchId, name: 'Caja 1' });
    sessionId = (await created<{ id: string }>('/sales/cash-sessions/open', { branchId, cashRegisterId: register.id, openingBalance: 100 })).id;
  }, 90000);

  afterAll(async () => {
    await app?.close();
    await database?.destroy();
  });

  describe('precio', () => {
    it('la cotización: otra talla del mismo producto no tiene diferencia, aunque hoy valga más; otro producto sí', async () => {
      const sale = await sell([{ sku: 'CAM-M', quantity: 3 }], { discount: 3 });
      const quote = async (takes: Item[]) => {
        const response = await api('post', '/sales/exchanges/quote').send({ branchId, originalSaleId: sale.id, returned: [back('CAM-M')], newItems: takes.map(line) });
        expect(response.status).toBe(200);
        return response.body as { difference: number; returnedTotal: number; newTotal: number; lines: Array<{ price: number; total: number; keepsPaidPrice: boolean }> };
      };
      const before = await snapshot();

      expect(await quote([{ sku: 'CAM-L', quantity: 1 }])).toMatchObject({ returnedTotal: 9, newTotal: 9, difference: 0, lines: [{ price: 9, total: 9, keepsPaidPrice: true }] });
      expect(await quote([{ sku: 'CHOMPA', quantity: 1 }])).toMatchObject({ returnedTotal: 9, newTotal: 25, difference: 16, lines: [{ price: 25, keepsPaidPrice: false }] });
      expect(await quote([{ sku: 'GORRA', quantity: 1 }])).toMatchObject({ difference: -3 });
      expect(await quote([{ sku: 'CAM-L', quantity: 2 }])).toMatchObject({ newTotal: 21, difference: 12 });
      expect(await snapshot()).toEqual(before); // cotizar no guarda nada
    });

    it('cambiar de talla devuelve y vende por lo pagado: la caja no se mueve y el stock sí', async () => {
      const sale = await sell([{ sku: 'CAM-M', quantity: 3 }], { discount: 3 });
      const [cash, stockM, stockL] = [await drawer(), await stock('CAM-M'), await stock('CAM-L')];

      const receipt = await exchanged({ sale, returned: [back('CAM-M')], takes: [{ sku: 'CAM-L', quantity: 1 }], difference: 0 });

      expect(receipt).toMatchObject({
        originalSale: { id: sale.id, invoiceNumber: sale.invoiceNumber },
        returned: [{ sku: 'CAM-M', quantity: 1, amount: 9 }],
        returnedTotal: 9,
        taken: [{ sku: 'CAM-L', quantity: 1, price: 9, total: 9 }],
        newTotal: 9,
        difference: 0,
      });
      expect(await drawer()).toBe(cash);
      expect([await stock('CAM-M'), await stock('CAM-L')]).toEqual([stockM + 1, stockL - 1]);
    });
  });

  describe('lo que queda registrado', () => {
    it('une la venta original, la devolución y la venta nueva, y mueve solo la diferencia', async () => {
      const sale = await sell([{ sku: 'CAM-M', quantity: 1 }]);
      const cash = await drawer();

      const receipt = await exchanged({ sale, returned: [back('CAM-M')], takes: [{ sku: 'CHOMPA', quantity: 1 }], difference: 15 });

      expect(await drawer()).toBe(cash + 15);
      const [row] = await database.db.query<Array<Record<string, string>>>(
        `SELECT e.original_sale_id, e.new_sale_id, r.sale_id, r.total_refunded, r.reason, s.total FROM exchanges e JOIN refunds r ON r.id = e.refund_id JOIN sales s ON s.id = e.new_sale_id WHERE e.id = $1`,
        [receipt.id],
      );
      expect(row).toEqual({ original_sale_id: sale.id, new_sale_id: receipt.newSale.id, sale_id: sale.id, total_refunded: '10.00', reason: 'Cambio de prenda', total: '25.00' });
      // Se ve desde las dos ventas
      for (const invoice of [sale.invoiceNumber, receipt.newSale.invoiceNumber]) {
        expect((await api('get', `/sales/invoice/${invoice}`)).body).toMatchObject({ exchanges: [{ id: receipt.id, originalSale: { id: sale.id }, newSale: { id: receipt.newSale.id } }] });
      }
    });

    it('lo que se lleva puede volver a cambiarse', async () => {
      const sale = await sell([{ sku: 'CAM-M', quantity: 1 }]);
      const first = await exchanged({ sale, returned: [back('CAM-M')], takes: [{ sku: 'CAM-S', quantity: 1 }], difference: 0 });
      const second = await exchanged({ sale: first.newSale, returned: [back('CAM-S')], takes: [{ sku: 'CAM-L', quantity: 1 }], difference: 0 });

      const seen = (await api('get', `/sales/invoice/${first.newSale.invoiceNumber}`)).body as { exchanges: Receipt[] };
      expect(seen.exchanges.map((item) => item.id)).toEqual([first.id, second.id]);
    });

    it('una prenda nueva de $0 se registra sin pago y devuelve lo pagado', async () => {
      const sale = await sell([{ sku: 'CAM-M', quantity: 1 }]);
      const cash = await drawer();

      const receipt = await exchanged({ sale, returned: [back('CAM-M')], takes: [{ sku: 'GORRA', quantity: 1, discountAmount: 6 }], difference: -10 });

      expect(receipt).toMatchObject({ newTotal: 0, difference: -10 });
      expect(await drawer()).toBe(cash - 10);
      expect((await api('get', `/sales/invoice/${receipt.newSale.invoiceNumber}`)).body).toMatchObject({ total: 0, payments: [] });
    });

    it('con un método que pide referencia solo la exige cuando el cliente paga', async () => {
      const paid = await sell([{ sku: 'CAM-M', quantity: 1 }], { method: bankCode, referenceNumber: 'TR-1' });
      await exchanged({ sale: paid, returned: [back('CAM-M')], takes: [{ sku: 'CAM-L', quantity: 1 }], difference: 0, paymentMethod: bankCode });

      const cheaper = await sell([{ sku: 'CAM-M', quantity: 1 }]);
      await exchanged({ sale: cheaper, returned: [back('CAM-M')], takes: [{ sku: 'GORRA', quantity: 1 }], difference: -4, paymentMethod: bankCode });

      const dearer = await sell([{ sku: 'CAM-M', quantity: 1 }]);
      const data = { sale: dearer, returned: [back('CAM-M')], takes: [{ sku: 'CHOMPA', quantity: 1 }], difference: 15, paymentMethod: bankCode };
      const before = await snapshot();
      expect((await exchange(data)).body).toMatchObject({ code: 'PAYMENT_REFERENCE_REQUIRED' });
      expect(await snapshot()).toEqual(before);
      await exchanged({ ...data, referenceNumber: 'TR-2' });
    });
  });

  describe('todo o nada', () => {
    it.each([
      ['la diferencia ya no es la que se mostró', { difference: 99 }, 'EXCHANGE_TOTAL_CHANGED'],
      ['el método de pago no existe', { paymentMethod: 'BITCOIN' }, 'PAYMENT_METHOD_NOT_FOUND'],
      ['se devuelve más de lo comprado', { returned: 'dos' }, 'INVALID_REFUND'],
      ['la prenda nueva no existe', { missing: true }, 'VARIANT_NOT_FOUND'],
    ])('si %s no se guarda ni la devolución ni la venta', async (_case, change: { difference?: number; paymentMethod?: string; returned?: string; missing?: boolean }, code) => {
      const sale = await sell([{ sku: 'CAM-M', quantity: 1 }]);
      const before = await snapshot();
      const data = body({ sale, returned: [back('CAM-M', change.returned ? 2 : 1)], takes: [{ sku: 'GORRA', quantity: 1 }], difference: change.difference ?? -4, paymentMethod: change.paymentMethod });
      if (change.missing) data.newItems[0].variantId = randomUUID();

      expect((await api('post', '/sales/exchanges').send(data)).body).toMatchObject({ code });
      expect(await snapshot()).toEqual(before);
    });

    it('una venta de otra tienda o inexistente no se puede cambiar', async () => {
      const response = await exchange({ sale: { id: randomUUID(), invoiceNumber: 'x' }, returned: [back('CAM-M')], takes: [{ sku: 'GORRA', quantity: 1 }], difference: -4 });

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({ code: 'SALE_NOT_FOUND' });
    });
  });

  describe('reintentos', () => {
    it('el mismo intento enviado otra vez responde con el cambio ya hecho, sin repetir nada', async () => {
      const sale = await sell([{ sku: 'CAM-M', quantity: 3 }]);
      const data = { sale, returned: [back('CAM-M')], takes: [{ sku: 'GORRA', quantity: 1 }], difference: -4, key: randomUUID() };
      const first = await exchanged(data);
      const after = await snapshot();

      expect((await exchanged(data)).id).toBe(first.id);
      expect(await snapshot()).toEqual(after);
    });

    it('enviado varias veces a la vez se registra una sola', async () => {
      const sale = await sell([{ sku: 'CAM-M', quantity: 3 }]);
      const data = { sale, returned: [back('CAM-M')], takes: [{ sku: 'GORRA', quantity: 1 }], difference: -4, key: randomUUID() };
      const before = await counts();

      const responses = await Promise.all(Array.from({ length: 5 }, () => exchange(data)));

      expect(responses.map((response) => response.status)).toEqual([201, 201, 201, 201, 201]);
      expect(new Set(responses.map((response) => (response.body as Receipt).id)).size).toBe(1);
      expect(await counts()).toEqual({ sales: before.sales + 1, refunds: before.refunds + 1, exchanges: before.exchanges + 1 });
    });

    it('reutilizar el identificador en otro cambio se rechaza', async () => {
      const key = randomUUID();
      const sale = await sell([{ sku: 'CAM-M', quantity: 2 }]);
      await exchanged({ sale, returned: [back('CAM-M')], takes: [{ sku: 'GORRA', quantity: 1 }], difference: -4, key });
      const other = await sell([{ sku: 'CAM-M', quantity: 1 }]);

      const response = await exchange({ sale: other, returned: [back('CAM-M')], takes: [{ sku: 'GORRA', quantity: 1 }], difference: -4, key });

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
    });

    it('una devolución sin cambio tampoco se repite con el mismo identificador, ni a la vez', async () => {
      const sale = await sell([{ sku: 'CAM-M', quantity: 5 }]);
      const refund = { branchId, saleId: sale.id, cashSessionId: sessionId, reason: 'x', items: [back('CAM-M')], clientRequestId: randomUUID() };
      const before = await snapshot();

      const responses = await Promise.all(Array.from({ length: 4 }, () => api('post', '/sales/refunds').send(refund)));
      const again = await api('post', '/sales/refunds').send(refund);

      const ids = [...responses, again].map((response) => (response.body as { id: string }).id);
      expect(new Set(ids).size).toBe(1);
      expect(await snapshot()).toEqual({ ...before, refunds: before.refunds + 1, drawer: before.drawer - 10, stockM: before.stockM + 1 });

      const other = await sell([{ sku: 'CAM-M', quantity: 1 }]);
      expect((await api('post', '/sales/refunds').send({ ...refund, saleId: other.id })).body).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
    });
  });

  it('cambios cruzados y ventas a la vez sobre las mismas prendas se registran todos, sin bloquearse entre sí', async () => {
    for (let round = 0; round < 6; round += 1) {
      const [first, second] = [await sell([{ sku: 'CAM-M', quantity: 1 }, { sku: 'GORRA', quantity: 1 }]), await sell([{ sku: 'CAM-M', quantity: 1 }, { sku: 'GORRA', quantity: 1 }])];

      const responses = await Promise.all([
        exchange({ sale: first, returned: [back('CAM-M')], takes: [{ sku: 'GORRA', quantity: 1 }], difference: -4 }),
        exchange({ sale: second, returned: [back('GORRA')], takes: [{ sku: 'CAM-M', quantity: 1 }], difference: 4 }),
        api('post', '/sales/refunds').send({ branchId, saleId: first.id, cashSessionId: sessionId, reason: 'x', items: [back('GORRA')] }),
        api('post', '/sales').send({ branchId, cashSessionId: sessionId, items: [line({ sku: 'GORRA', quantity: 1 }), line({ sku: 'CAM-M', quantity: 1 })], payments: [{ paymentMethod: 'EFECTIVO', amount: 16 }] }),
      ]);

      expect(responses.map((response) => response.status)).toEqual([201, 201, 201, 201]);
    }
  }, 60000);

  describe('qué pasó con las prendas de una venta', () => {
    interface History {
      units: { sold: number; exchanged: number; returned: number };
      fromExchange: boolean;
    }
    const byInvoice = async (invoice: string) =>
      (await api('get', `/sales/invoice/${invoice}`)).body as History & { items: Array<{ sku: string; refundedQty: number; exchangedQty: number }> };
    const listed = async (invoice: string) =>
      ((await api('get', '/sales/paginated?limit=100')).body as { data: Array<History & { invoiceNumber: string }> }).data.find((sale) => sale.invoiceNumber === invoice)!;
    const inShift = async (invoice: string) =>
      ((await api('get', `/sales/cash-sessions/${sessionId}/details`)).body as { sales: Array<History & { invoiceNumber: string }> }).sales.find((sale) => sale.invoiceNumber === invoice)!;

    it('separa lo cambiado de lo devuelto, en la venta, en la lista y en el turno', async () => {
      // La misma prenda en dos líneas: lo cambiado se reparte entre ellas
      const sale = await sell([{ sku: 'CAM-M', quantity: 1 }, { sku: 'GORRA', quantity: 1 }, { sku: 'CAM-M', quantity: 2 }]);
      const receipt = await exchanged({ sale, returned: [back('CAM-M', 2)], takes: [{ sku: 'CAM-L', quantity: 2 }], difference: 0 });
      await created('/sales/refunds', { branchId, saleId: sale.id, cashSessionId: sessionId, reason: 'x', items: [back('GORRA')] });

      const original = { units: { sold: 4, exchanged: 2, returned: 1 }, fromExchange: false };
      for (const seen of [await byInvoice(sale.invoiceNumber), await listed(sale.invoiceNumber), await inShift(sale.invoiceNumber)]) {
        expect(seen).toMatchObject(original);
      }
      // De sus dos devoluciones, una es la del cambio
      const { refunds, exchanges } = (await api('get', `/sales/invoice/${sale.invoiceNumber}`)).body as { refunds: Array<{ id: string; reason: string }>; exchanges: Array<{ refundId: string }> };
      expect(refunds.filter((refund) => exchanges.some((item) => item.refundId === refund.id)).map((refund) => refund.reason)).toEqual(['Cambio de prenda']);

      const lines = (await byInvoice(sale.invoiceNumber)).items.map((item) => [item.sku, item.refundedQty, item.exchangedQty]);
      expect(lines.sort()).toEqual([['CAM-M', 1, 1], ['CAM-M', 1, 1], ['GORRA', 1, 0]]);

      const next = { units: { sold: 2, exchanged: 0, returned: 0 }, fromExchange: true };
      for (const seen of [await byInvoice(receipt.newSale.invoiceNumber), await listed(receipt.newSale.invoiceNumber), await inShift(receipt.newSale.invoiceNumber)]) {
        expect(seen).toMatchObject(next);
      }
    });

    it('la venta nueva que se vuelve a cambiar queda como cambiada y sigue viniendo de un cambio', async () => {
      const sale = await sell([{ sku: 'CAM-M', quantity: 1 }]);
      const first = await exchanged({ sale, returned: [back('CAM-M')], takes: [{ sku: 'CAM-S', quantity: 1 }], difference: 0 });
      await exchanged({ sale: first.newSale, returned: [back('CAM-S')], takes: [{ sku: 'CAM-L', quantity: 1 }], difference: 0 });

      expect(await listed(first.newSale.invoiceNumber)).toMatchObject({ units: { sold: 1, exchanged: 1, returned: 0 }, fromExchange: true });
    });
  });

  describe('permisos', () => {
    it('hacen falta los dos permisos: devolver y vender', async () => {
      const onlyRefunds = await userWith('devoluciones', [APP_PERMISSIONS.SALES_REFUND]);
      const onlySales = await userWith('ventas', [APP_PERMISSIONS.POS_SELL]);
      const sale = await sell([{ sku: 'CAM-M', quantity: 1 }]);
      const data = { sale, returned: [back('CAM-M')], takes: [{ sku: 'GORRA', quantity: 1 }], difference: -4 };

      for (const user of [onlyRefunds, onlySales]) {
        expect((await exchange(data, user)).body).toMatchObject({ code: 'PERMISSION_DENIED' });
        expect((await api('post', '/sales/exchanges/quote', user).send(body(data))).status).toBe(403);
      }
    });

    it('no se cotiza en una sucursal que no se tiene asignada', async () => {
      const cashier = await userWith('cajera', [APP_PERMISSIONS.SALES_REFUND, APP_PERMISSIONS.POS_SELL]);
      const sale = await sell([{ sku: 'CAM-M', quantity: 1 }]);
      const data = body({ sale, returned: [back('CAM-M')], takes: [{ sku: 'GORRA', quantity: 1 }], difference: -4 });

      const response = await api('post', '/sales/exchanges/quote', cashier).send({ ...data, branchId: otherBranchId });

      expect(response.body).toMatchObject({ code: 'BRANCH_ACCESS_DENIED' });
    });

    it('datos incompletos son un 400, no un error interno', async () => {
      for (const data of [{}, { branchId, originalSaleId: 'x', returned: [], newItems: [] }]) {
        expect((await api('post', '/sales/exchanges').send(data)).status).toBe(400);
      }
    });
  });

  describe('cómo se cuentan en las cifras', () => {
    interface Shift {
      session: { openingBalance: number; expectedBalance: number };
      kpis: {
        grossSales: number; netSales: number; cashSales: number; totalExpenses: number; totalRefunds: number; cashRefunds: number;
        salesCount: number; refundsCount: number; exchanges: { count: number; charged: number; returned: number };
      };
      exchanges: Array<{ id: string; originalInvoiceNumber: string; newInvoiceNumber: string; returnedTotal: number; newTotal: number; charged: number; returned: number }>;
    }
    interface Today {
      totalSales: number; netSales: number; netItemsCount: number;
      refunds: { totalRefunded: number; itemsCount: number; count: number };
      exchanges: { count: number; itemsCount: number; charged: number; returned: number };
    }
    const shift = async () => (await api('get', `/sales/cash-sessions/${sessionId}/details`)).body as Shift;
    const dashboard = async () => (await api('get', `/dashboard/metrics?branchId=${branchId}`)).body as { today: Today; paymentMethods: { total: number }; topProducts: Array<{ sku: string; quantitySold: number }> };
    const figures = async () => {
      const [{ kpis, session }, { today, paymentMethods }] = [await shift(), await dashboard()];
      return { kpis, session, today, collected: paymentMethods.total };
    };
    /** Cuánto cambió cada cifra con una operación. */
    const change = async (operation: () => Promise<unknown>) => {
      const before = await figures();
      await operation();
      const after = await figures();
      const delta = (pick: (data: Awaited<ReturnType<typeof figures>>) => number) => Math.round((pick(after) - pick(before)) * 100) / 100;
      return {
        shift: {
          gross: delta((d) => d.kpis.grossSales), net: delta((d) => d.kpis.netSales), refunded: delta((d) => d.kpis.totalRefunds), tickets: delta((d) => d.kpis.salesCount),
          returns: delta((d) => d.kpis.refundsCount), exchanges: delta((d) => d.kpis.exchanges.count), charged: delta((d) => d.kpis.exchanges.charged), givenBack: delta((d) => d.kpis.exchanges.returned),
          drawer: delta((d) => d.session.expectedBalance),
        },
        today: {
          gross: delta((d) => d.today.totalSales), net: delta((d) => d.today.netSales), returns: delta((d) => d.today.refunds.count), returnedMoney: delta((d) => d.today.refunds.totalRefunded),
          returnedItems: delta((d) => d.today.refunds.itemsCount), netItems: delta((d) => d.today.netItemsCount), exchanges: delta((d) => d.today.exchanges.count),
          exchangedItems: delta((d) => d.today.exchanges.itemsCount), charged: delta((d) => d.today.exchanges.charged), givenBack: delta((d) => d.today.exchanges.returned),
          collected: delta((d) => d.collected),
        },
      };
    };
    const untouched = {
      shift: { gross: 0, net: 0, refunded: 0, tickets: 0, returns: 0, exchanges: 1, charged: 0, givenBack: 0, drawer: 0 },
      today: { gross: 0, net: 0, returns: 0, returnedMoney: 0, returnedItems: 0, netItems: 0, exchanges: 1, exchangedItems: 1, charged: 0, givenBack: 0, collected: 0 },
    };

    it('un cambio sin diferencia solo se cuenta como cambio: ni venta, ni devolución, ni ticket', async () => {
      const sale = await sell([{ sku: 'CAM-M', quantity: 1 }]);

      expect(await change(() => exchanged({ sale, returned: [back('CAM-M')], takes: [{ sku: 'CAM-L', quantity: 1 }], difference: 0 }))).toEqual(untouched);
    });

    it('si el cliente paga encima, las ventas suben solo la diferencia', async () => {
      const sale = await sell([{ sku: 'CAM-M', quantity: 1 }]);

      expect(await change(() => exchanged({ sale, returned: [back('CAM-M')], takes: [{ sku: 'CHOMPA', quantity: 1 }], difference: 15 }))).toEqual({
        shift: { ...untouched.shift, gross: 15, net: 15, charged: 15, drawer: 15 },
        today: { ...untouched.today, gross: 15, net: 15, charged: 15, collected: 15 },
      });
    });

    it('si se le devuelve dinero, aparece en los cambios y no como una devolución más', async () => {
      const sale = await sell([{ sku: 'CAM-M', quantity: 1 }]);

      expect(await change(() => exchanged({ sale, returned: [back('CAM-M')], takes: [{ sku: 'GORRA', quantity: 1 }], difference: -4 }))).toEqual({
        shift: { ...untouched.shift, net: -4, refunded: 4, givenBack: 4, drawer: -4 },
        today: { ...untouched.today, net: -4, givenBack: 4, collected: -4 },
      });
    });

    it('una devolución sin cambio sigue contando como devolución', async () => {
      const sale = await sell([{ sku: 'CAM-M', quantity: 1 }]);

      const result = await change(() => created('/sales/refunds', { branchId, saleId: sale.id, cashSessionId: sessionId, reason: 'x', items: [back('CAM-M')] }));

      expect(result.shift).toMatchObject({ refunded: 10, returns: 1, exchanges: 0, drawer: -10 });
      expect(result.today).toMatchObject({ returns: 1, returnedMoney: 10, returnedItems: 1, netItems: -1, exchanges: 0 });
    });

    it('el turno lista cada cambio con sus dos ventas y sus cifras suman', async () => {
      const sale = await sell([{ sku: 'CAM-M', quantity: 1 }]);
      const receipt = await exchanged({ sale, returned: [back('CAM-M')], takes: [{ sku: 'GORRA', quantity: 1 }], difference: -4 });

      const { exchanges, kpis, session } = await shift();

      expect(exchanges.find((item) => item.id === receipt.id)).toMatchObject({
        originalInvoiceNumber: sale.invoiceNumber, newInvoiceNumber: receipt.newSale.invoiceNumber, returnedTotal: 10, newTotal: 6, charged: 0, returned: 4,
      });
      // Ventas - devoluciones = netas, y lo devuelto en cambios es parte de lo devuelto
      expect(Math.round((kpis.grossSales - kpis.totalRefunds) * 100) / 100).toBe(kpis.netSales);
      expect(kpis.exchanges.returned).toBeLessThanOrEqual(kpis.totalRefunds);
      expect(Math.round((session.openingBalance + kpis.cashSales - kpis.totalExpenses - kpis.cashRefunds) * 100) / 100).toBe(session.expectedBalance);
    });

    it('los productos más vendidos no cuentan lo que se devolvió al cambiar', async () => {
      const quantityOf = async (sku: string) => (await dashboard()).topProducts.find((product) => product.sku === sku)?.quantitySold ?? 0;
      const sale = await sell([{ sku: 'CAM-S', quantity: 100 }]);
      const [small, large] = [await quantityOf('CAM-S'), await quantityOf('CAM-L')];

      await exchanged({ sale, returned: [back('CAM-S', 40)], takes: [{ sku: 'CAM-L', quantity: 40 }], difference: 0 });

      expect([await quantityOf('CAM-S'), await quantityOf('CAM-L')]).toEqual([small - 40, large + 40]);
    });

    it('el cierre de caja calcula el mismo efectivo que el arqueo muestra', async () => {
      const { session } = await shift();
      const closed = await api('post', `/sales/cash-sessions/${sessionId}/close`).send({ closingBalance: session.expectedBalance });

      expect(closed.body).toMatchObject({ expectedBalance: session.expectedBalance, difference: 0 });
      expect((await shift()).session.expectedBalance).toBe(session.expectedBalance);
    });
  });

  it('la migración se puede revertir y volver a aplicar', async () => {
    const exists = async () => (await database.db.query<unknown[]>(`SELECT 1 FROM information_schema.tables WHERE table_name = 'exchanges'`)).length > 0;
    expect(await exists()).toBe(true);
    for (let undone = 0; undone < 50 && (await exists()); undone++) await database.db.undoLastMigration();
    expect(await exists()).toBe(false);
    await database.db.runMigrations();
    expect(await exists()).toBe(true);
  });
});
