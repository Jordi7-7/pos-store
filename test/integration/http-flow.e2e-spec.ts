// El entorno se fija antes de cargar AppModule (ver http-test-env)
import { httpDatabaseName, onboardingKey, run } from './support/http-test-env';
import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import request, { Response } from 'supertest';
import { APP_PERMISSIONS } from '../../src/common/enums/permissions.enum';
import { AppModule } from '../../src/app.module';
import { S3Service } from '../../src/modules/media/services/s3.service';
import { configureApp } from '../../src/app.setup';
import { startTestDatabase, TestDatabase } from './support/integration-database';

/**
 * Recorre la API por HTTP con la configuración real (validación, guards, filtro de errores y
 * cabeceras de seguridad): onboarding, login, caja, producto, venta, devolución y cierre. Es lo
 * que consumen el front web y el móvil, así que aquí se fija el contrato de respuestas y errores.
 */
describe('API por HTTP: flujo completo y contrato de errores', () => {
  // La IP del cliente es la última entrada de X-Forwarded-For (TRUST_PROXY=1): una distinta por
  // ejecución evita que los contadores de intentos de Redis de otras corridas afecten a estas pruebas.
  const clientIp = `10.${parseInt(run.slice(0, 2), 16)}.${parseInt(run.slice(2, 4), 16)}.${parseInt(run.slice(4, 6), 16)}`;
  const password = 'clave-segura-123';
  const slug = `tienda-http-${run}`;

  let database: TestDatabase;
  let app: NestExpressApplication;
  let ownerToken: string;
  let ownerRefresh: string;
  let branchId: string;
  let cashRegisterId: string;
  let variantId: string;
  let sessionId: string;
  let saleId: string;

  const api = (method: 'get' | 'post' | 'put' | 'delete', path: string, token?: string, ip = clientIp) => {
    const call = request(app.getHttpServer())[method](path).set('X-Forwarded-For', ip);
    return token ? call.set('Authorization', `Bearer ${token}`) : call;
  };

  const expectErrorEnvelope = (response: Response, status: number, code: string): void => {
    expect(response.status).toBe(status);
    expect(response.body).toMatchObject({ statusCode: status, code, path: expect.any(String) as string, timestamp: expect.any(String) as string });
    expect(typeof (response.body as { message: unknown }).message).toBe('string');
    expect((response.body as { requestId: string }).requestId).toBe(response.headers['x-request-id']);
  };

  beforeAll(async () => {
    database = await startTestDatabase('http', httpDatabaseName);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configureApp(app);
    await app.init();
  }, 90000);

  afterAll(async () => {
    await app?.close();
    await database?.destroy();
  });

  it('GET /health es público y confirma que la API llega a la base de datos', async () => {
    const response = await api('get', '/health');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });

  describe('alta de la tienda y sesión', () => {
    it('el onboarding exige la clave y crea tienda, sucursal y propietario', async () => {
      const body = {
        tenantName: 'Tienda HTTP',
        slug,
        ruc: `09${run}00000`.slice(0, 13).padEnd(13, '0'),
        country: 'EC',
        currencyCode: 'USD',
        currencySymbol: '$',
        timezone: 'America/Guayaquil',
        adminName: 'Dueña',
        username: 'duena',
        password,
        branchName: 'Matriz',
        branchAddress: 'Centro',
      };

      expectErrorEnvelope(await api('post', '/auth/onboard').send(body), 401, 'ONBOARDING_UNAUTHORIZED');

      const created = await api('post', '/auth/onboard').set('x-onboarding-key', onboardingKey).send(body);
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({ tenant: { slug }, user: { username: 'duena', isOwner: true }, branch: { name: 'Matriz' } });
      branchId = (created.body as { branch: { id: string } }).branch.id;
    });

    it('login: devuelve los tokens y nunca la contraseña', async () => {
      const response = await api('post', '/auth/login').send({ email: 'DUENA', password, tenantSlug: slug });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ accessToken: expect.any(String), refreshToken: expect.any(String) });
      ownerToken = (response.body as { accessToken: string }).accessToken;
      ownerRefresh = (response.body as { refreshToken: string }).refreshToken;
    });

    it('el perfil trae al propietario con acceso total, su tienda y sucursales, sin datos sensibles', async () => {
      const response = await api('get', '/auth/profile', ownerToken);

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        username: 'duena',
        isOwner: true,
        permissions: ['*'],
        tenant: { slug, currencyCode: 'USD' },
        branches: [{ id: branchId, name: 'Matriz' }],
      });
      expect(JSON.stringify(response.body)).not.toMatch(/password|"pin"/i);
    });

    it('refresh rota los tokens y el anterior deja de servir (reutilización detectada)', async () => {
      const rotated = await api('post', '/auth/refresh').send({ refreshToken: ownerRefresh });
      expect(rotated.status).toBe(200);
      const next = rotated.body as { accessToken: string; refreshToken: string };
      expect(next.refreshToken).not.toBe(ownerRefresh);

      expectErrorEnvelope(await api('post', '/auth/refresh').send({ refreshToken: ownerRefresh }), 401, 'SESSION_EXPIRED');
      // reutilizar el viejo revoca la sesión: el nuevo tampoco sirve
      expectErrorEnvelope(await api('post', '/auth/refresh').send({ refreshToken: next.refreshToken }), 401, 'SESSION_EXPIRED');

      const again = await api('post', '/auth/login').send({ email: 'duena', password, tenantSlug: slug });
      ownerToken = (again.body as { accessToken: string }).accessToken;
    });
  });

  describe('flujo de caja: producto, apertura, venta, devolución y cierre', () => {
    it('crea la caja y un producto con stock inicial', async () => {
      const register = await api('post', '/cash-registers', ownerToken).send({ branchId, name: 'Caja 1' });
      expect(register.status).toBe(201);
      cashRegisterId = (register.body as { id: string }).id;

      const product = await api('post', '/products/simple', ownerToken).send({
        name: 'Camisa',
        description: 'Camisa de algodón',
        sku: 'HTTP-1',
        purchasePrice: 4,
        salePrice: 10,
        stocks: [{ branchId, quantity: 20 }],
      });
      expect(product.status).toBe(201);
      variantId = (product.body as { variants: Array<{ id: string }> }).variants[0].id;
    });

    it('abre la sesión de caja', async () => {
      const response = await api('post', '/sales/cash-sessions/open', ownerToken).send({ branchId, cashRegisterId, openingBalance: 50 });

      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({ status: 'OPEN', openingBalance: 50, branch: { id: branchId }, cashRegister: { id: cashRegisterId } });
      sessionId = (response.body as { id: string }).id;

      const active = await api('get', `/sales/cash-sessions/active?branchId=${branchId}&cashRegisterId=${cashRegisterId}`, ownerToken);
      expect(active.status).toBe(200);
      expect(active.body).toMatchObject({ id: sessionId });
    });

    it('vende: número de factura, totales exactos y stock descontado', async () => {
      const response = await api('post', '/sales', ownerToken).send({
        branchId,
        cashSessionId: sessionId,
        items: [{ variantId, quantity: 3, price: 10 }],
        payments: [{ paymentMethod: 'EFECTIVO', amount: 30 }],
      });

      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({ invoiceNumber: '001-001-000000001', total: 30, status: 'COMPLETED' });
      saleId = (response.body as { id: string }).id;
    });

    it('un pago que no cubre el total responde INSUFFICIENT_PAYMENT', async () => {
      const response = await api('post', '/sales', ownerToken).send({
        branchId,
        cashSessionId: sessionId,
        items: [{ variantId, quantity: 1, price: 10 }],
        payments: [{ paymentMethod: 'EFECTIVO', amount: 5 }],
      });

      expectErrorEnvelope(response, 400, 'INSUFFICIENT_PAYMENT');
    });

    it('devuelve una unidad y marca la venta como parcialmente devuelta', async () => {
      const response = await api('post', '/sales/refunds', ownerToken).send({
        branchId,
        saleId,
        cashSessionId: sessionId,
        reason: 'Talla equivocada',
        items: [{ variantId, quantity: 1 }],
      });

      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({ totalRefunded: 10, reason: 'Talla equivocada' });
      const sale = await api('get', '/sales/invoice/001-001-000000001', ownerToken);
      expect(sale.body).toMatchObject({ status: 'PARTIALLY_REFUNDED' });
    });

    it('el detalle de la sesión cuadra: ventas, devoluciones y efectivo esperado', async () => {
      const response = await api('get', `/sales/cash-sessions/${sessionId}/details`, ownerToken);

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        kpis: { grossSales: 30, netSales: 20, cashSales: 30, totalRefunds: 10, salesCount: 1, refundsCount: 1 },
        session: { openingBalance: 50, expectedBalance: 70 },
      });
    });

    it('cierra la caja sin diferencia', async () => {
      const response = await api('post', `/sales/cash-sessions/${sessionId}/close`, ownerToken).send({ closingBalance: 70 });

      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({ status: 'CLOSED', closingBalance: 70, expectedBalance: 70, difference: 0 });
    });

    it('el dashboard y los listados reflejan la jornada', async () => {
      const dashboard = await api('get', `/dashboard/metrics?branchId=${branchId}`, ownerToken);
      expect(dashboard.status).toBe(200);
      expect(dashboard.body).toMatchObject({ today: { totalSales: 30, refunds: { totalRefunded: 10 } }, paymentMethods: { cash: { amount: 20 } } });

      const products = await api('get', '/products?page=1&limit=10', ownerToken);
      expect(products.body).toMatchObject({ meta: { total: 1, page: 1, limit: 10 } });

      const sales = await api('get', '/sales/paginated?page=1&limit=10', ownerToken);
      expect(sales.status).toBe(200);
      expect((sales.body as { data: unknown[] }).data).toHaveLength(1);

      const sessions = await api('get', `/sales/cash-sessions?branchId=${branchId}`, ownerToken);
      expect(sessions.body).toMatchObject([{ id: sessionId, status: 'CLOSED', totalSales: 20 }]);
    });
  });

  describe('contrato de errores', () => {
    it('sin token: 401 AUTH_TOKEN_MISSING; con token inválido: 401 AUTH_TOKEN_INVALID', async () => {
      expectErrorEnvelope(await api('get', '/branches'), 401, 'AUTH_TOKEN_MISSING');
      expectErrorEnvelope(await api('get', '/branches', 'no-es-un-token'), 401, 'AUTH_TOKEN_INVALID');
    });

    it('editar un producto simple o una variante con precios negativos se rechaza y no cambia nada', async () => {
      const created = await api('post', '/products/simple', ownerToken).send({ name: 'Editable', description: 'x', sku: 'HTTP-EDIT', purchasePrice: 2, salePrice: 5 });
      const product = created.body as { id: string; variants: Array<{ id: string }> };
      const variantId = product.variants[0]?.id ?? '';

      const simple = await api('put', `/products/${product.id}/simple`, ownerToken).send({ salePrice: -5 });
      const variant = await api('put', `/products/variants/${variantId}`, ownerToken).send({ purchasePrice: -1 });
      const wholesale = await api('put', `/products/variants/${variantId}`, ownerToken).send({ wholesalePrice: -3 });

      for (const response of [simple, variant, wholesale]) expect(response.status).toBe(400);
      const after = await api('get', `/products/${product.id}`, ownerToken);
      expect((after.body as { variants: Array<{ salePrice: number; purchasePrice: number }> }).variants[0]).toMatchObject({ salePrice: 5, purchasePrice: 2 });
    });

    it('precios o existencias negativos y demasiadas variantes se rechazan con VALIDATION_FAILED', async () => {
      const negativePrice = await api('post', '/products/simple', ownerToken).send({ name: 'Negativo', description: 'x', sku: 'HTTP-NEG', purchasePrice: -1, salePrice: 2 });
      const negativeStock = await api('post', '/products/simple', ownerToken).send({ name: 'Negativo', description: 'x', sku: 'HTTP-NEG2', purchasePrice: 1, salePrice: 2, stocks: [{ branchId, quantity: -5 }] });
      const tooMany = await api('post', '/products/variable', ownerToken).send({
        name: 'Enorme', description: 'x', baseSku: 'ENORME',
        variants: Array.from({ length: 501 }, (_, index) => ({ sku: `ENORME-${index}`, purchasePrice: 1, salePrice: 2, attributeValues: [] })),
      });

      for (const response of [negativePrice, negativeStock, tooMany]) {
        expect(response.status).toBe(400);
        expect(response.body).toMatchObject({ code: expect.stringMatching(/VALIDATION_FAILED|BAD_REQUEST/) as string });
      }
    });

    it('cuerpo inválido: 400 VALIDATION_FAILED con la lista de errores por campo', async () => {
      const response = await api('post', '/products/simple', ownerToken).send({ name: 'Sin SKU', description: 'x', purchasePrice: 'caro', salePrice: 10 });

      expectErrorEnvelope(response, 400, 'VALIDATION_FAILED');
      expect(Array.isArray((response.body as { details: unknown }).details)).toBe(true);
      expect((response.body as { details: string[] }).details.length).toBeGreaterThan(0);
    });

    it('los campos que no están en el DTO se descartan en lugar de rechazar la petición', async () => {
      const response = await api('post', '/auth/login').send({ email: 'duena', password, tenantSlug: slug, rol: 'admin', isOwner: true });
      expect(response.status).toBe(200);
    });

    it('SKU repetido: 409 SKU_TAKEN con el SKU en details', async () => {
      const response = await api('post', '/products/simple', ownerToken).send({ name: 'Otra', description: 'x', sku: 'HTTP-1', purchasePrice: 1, salePrice: 2 });

      expectErrorEnvelope(response, 409, 'SKU_TAKEN');
      expect(response.body).toMatchObject({ details: { sku: 'HTTP-1' } });
    });

    it('un recurso inexistente: 404 con el mismo formato', async () => {
      expectErrorEnvelope(await api('get', '/sales/cash-sessions/00000000-0000-4000-8000-000000000000/details', ownerToken), 404, 'CASH_SESSION_NOT_FOUND');
      expectErrorEnvelope(await api('get', '/ruta-que-no-existe', ownerToken), 404, 'NOT_FOUND');
    });

    it('un usuario con un rol limitado recibe 403 PERMISSION_DENIED en lo que no le corresponde', async () => {
      const role = await api('post', '/roles', ownerToken).send({ name: 'Solo ver POS', permissions: [APP_PERMISSIONS.VIEW_POS] });
      expect(role.status).toBe(201);
      const user = await api('post', '/users', ownerToken).send({ name: 'Caja', username: 'cajero1', password, roleId: (role.body as { id: string }).id, branchIds: [branchId] });
      expect(user.status).toBe(201);
      expect(JSON.stringify(user.body)).not.toMatch(/password|"pin"/i);

      const login = await api('post', '/auth/login').send({ email: 'cajero1', password, tenantSlug: slug });
      const cashierToken = (login.body as { accessToken: string }).accessToken;

      expectErrorEnvelope(
        await api('post', '/products/simple', cashierToken).send({ name: 'X', description: 'x', sku: 'NO-PUEDE', purchasePrice: 1, salePrice: 2 }),
        403,
        'PERMISSION_DENIED',
      );
      expectErrorEnvelope(await api('get', '/users', cashierToken), 403, 'PERMISSION_DENIED');
    });

    it('un usuario deshabilitado deja de entrar y no se revela que existe si la contraseña es incorrecta', async () => {
      const users = await api('get', '/users', ownerToken);
      const cashier = (users.body as Array<{ id: string; username: string }>).find((candidate) => candidate.username === 'cajero1');
      await api('put', `/users/${cashier?.id}`, ownerToken).send({ isActive: false });

      expectErrorEnvelope(await api('post', '/auth/login').send({ email: 'cajero1', password, tenantSlug: slug }), 401, 'USER_DISABLED');
      expectErrorEnvelope(await api('post', '/auth/login').send({ email: 'cajero1', password: 'incorrecta-1', tenantSlug: slug }), 401, 'INVALID_CREDENTIALS');
    });

    it('tras demasiados intentos fallidos el login responde 429 TOO_MANY_ATTEMPTS, incluso con la clave correcta', async () => {
      const attackerIp = `172.16.${parseInt(run.slice(0, 2), 16)}.${parseInt(run.slice(2, 4), 16)}`;
      for (let attempt = 0; attempt < 5; attempt++) {
        expectErrorEnvelope(await api('post', '/auth/login', undefined, attackerIp).send({ email: 'duena', password: 'incorrecta-1', tenantSlug: slug }), 401, 'INVALID_CREDENTIALS');
      }

      expectErrorEnvelope(await api('post', '/auth/login', undefined, attackerIp).send({ email: 'duena', password, tenantSlug: slug }), 429, 'TOO_MANY_ATTEMPTS');
    });
  });

  describe('inventario con fotos (GET /reports/stock-photos y /reports/product-photos/:id)', () => {
    it('lee los filtros de la dirección y no devuelve el costo', async () => {
      const all = await api('get', '/reports/stock-photos?photoFilter=ALL&stockFilter=ALL&categoryIds=&search=&page=1&limit=1', ownerToken);
      expect(all.status).toBe(200);
      expect(all.body).toMatchObject({ meta: { page: 1, limit: 1 } });
      expect((all.body as { data: unknown[] }).data).toHaveLength(1);
      expect(JSON.stringify(all.body)).not.toMatch(/purchasePrice|cost/i);

      expectErrorEnvelope(await api('get', '/reports/stock-photos?stockFilter=otro', ownerToken), 400, 'VALIDATION_FAILED');
      expectErrorEnvelope(await api('get', '/reports/stock-photos'), 401, 'AUTH_TOKEN_MISSING');
    });

    it('entrega los bytes de una foto con su tipo', async () => {
      const [{ tenantId }] = await database.db.query<Array<{ tenantId: string }>>(`SELECT tenant_id AS "tenantId" FROM branches WHERE id = $1`, [branchId]);
      const [{ id }] = await database.db.query<Array<{ id: string }>>(`INSERT INTO product_images (tenant_id, url) VALUES ($1, 'http/foto.jpg') RETURNING id`, [tenantId]);
      const getFile = jest.spyOn(app.get(S3Service), 'getFile').mockResolvedValue({ body: new Uint8Array([255, 216, 255, 217]), contentType: 'image/jpeg' });

      const response = await api('get', `/reports/product-photos/${id}`, ownerToken);

      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toBe('image/jpeg');
      expect(response.headers['cache-control']).toBe('private, max-age=3600');
      expect([...(response.body as Buffer)]).toEqual([255, 216, 255, 217]);
      expect(getFile).toHaveBeenCalledWith('http/foto.jpg');
      expectErrorEnvelope(await api('get', `/reports/product-photos/${id}`), 401, 'AUTH_TOKEN_MISSING');
      getFile.mockRestore();
    });
  });

  describe('cabeceras de seguridad', () => {
    it('helmet las añade y no se anuncia el framework', async () => {
      const response = await api('get', '/branches', ownerToken);

      expect(response.headers['x-powered-by']).toBeUndefined();
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['strict-transport-security']).toBeDefined();
    });
  });

  describe('venta sin conexión: POST /sales/offline', () => {
    const offlineSale = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
      branchId,
      cashSessionId: sessionId,
      items: [{ variantId, quantity: 1, price: 10 }],
      payments: [{ paymentMethod: 'EFECTIVO', amount: 10 }],
      clientRequestId: 'http-offline-0001',
      occurredAt: new Date().toISOString(),
      offlineReference: 'OFF-HTTP-0001',
      ...overrides,
    });

    it('exige los tres datos del modo sin conexión', async () => {
      for (const field of ['clientRequestId', 'occurredAt', 'offlineReference']) {
        const { [field]: _omitted, ...body } = offlineSale();
        const response = await api('post', '/sales/offline', ownerToken).send(body);

        expectErrorEnvelope(response, 400, 'VALIDATION_FAILED');
        expect(JSON.stringify((response.body as { details: unknown }).details)).toContain(field);
      }
    });

    it('requiere sesión: sin token responde 401', async () => {
      expect((await api('post', '/sales/offline').send(offlineSale())).status).toBe(401);
    });

    it('con el turno ya cerrado se rechaza con NO_OPEN_CASH_SESSION y el contrato de errores', async () => {
      expectErrorEnvelope(await api('post', '/sales/offline', ownerToken).send(offlineSale()), 409, 'NO_OPEN_CASH_SESSION');
    });

    it('con un turno abierto sincroniza la venta con su hora, y se encuentra por el folio definitivo y por el provisional', async () => {
      const opened = await api('post', '/sales/cash-sessions/open', ownerToken).send({ branchId, cashRegisterId, openingBalance: 0 });
      expect(opened.status).toBe(201);
      const openSessionId = (opened.body as { id: string }).id;
      // el turno lleva abierto un rato: así una venta hecha hace un minuto cae dentro del turno
      await database.db.query(`UPDATE cash_sessions SET opened_at = now() - interval '2 hours' WHERE id = $1`, [openSessionId]);
      const occurredAt = new Date(Date.now() - 60_000).toISOString();

      const response = await api('post', '/sales/offline', ownerToken).send(offlineSale({ cashSessionId: openSessionId, occurredAt }));

      expect(response.status).toBe(201);
      const sale = response.body as { id: string; invoiceNumber: string; createdAt: string };
      expect(new Date(sale.createdAt).toISOString()).toBe(occurredAt);

      const byFolio = await api('get', `/sales/invoice/${sale.invoiceNumber}`, ownerToken);
      const byAlias = await api('get', '/sales/invoice/off-http-0001', ownerToken);
      expect(byFolio.body).toMatchObject({ id: sale.id, offlineReference: 'OFF-HTTP-0001' });
      expect(byAlias.body).toMatchObject({ id: sale.id, invoiceNumber: sale.invoiceNumber });

      // el reintento con la misma clave devuelve la misma venta
      const retry = await api('post', '/sales/offline', ownerToken).send(offlineSale({ cashSessionId: openSessionId, occurredAt }));
      expect(retry.body).toMatchObject({ id: sale.id });
    });

    it('POST /sales ignora occurredAt y offlineReference: una venta en línea no cambia su hora ni su número', async () => {
      const active = await api('get', `/sales/cash-sessions/active?branchId=${branchId}&cashRegisterId=${cashRegisterId}`, ownerToken);
      const activeSessionId = (active.body as { id: string }).id;

      const response = await api('post', '/sales', ownerToken).send({
        branchId,
        cashSessionId: activeSessionId,
        items: [{ variantId, quantity: 1, price: 10 }],
        payments: [{ paymentMethod: 'EFECTIVO', amount: 10 }],
        occurredAt: '2020-01-01T00:00:00.000Z',
        offlineReference: 'OFF-ENLINEA-01',
      });

      expect(response.status).toBe(201);
      expect(new Date((response.body as { createdAt: string }).createdAt).getFullYear()).toBeGreaterThan(2020);
      expect(await api('get', '/sales/invoice/OFF-ENLINEA-01', ownerToken).then((r) => r.status)).toBe(404);
    });
  });

  describe('entradas y salidas manuales de inventario (POST /products/inventory-documents)', () => {
    const body = (overrides: Record<string, unknown> = {}) => ({ branchId, kind: 'ENTRY', reason: 'DONACION', comment: 'Muestra', lines: [{ variantId, quantity: 2 }], ...overrides });

    it('registra una entrada: 201 con número, líneas y sin campos de más', async () => {
      const response = await api('post', '/products/inventory-documents', ownerToken).send(body({ isOwner: true, tenantId: 'otro' }));

      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({ number: expect.stringMatching(/^ENT-\d{6}$/) as string, kind: 'ENTRY', reason: 'DONACION', comment: 'Muestra', branchId, lines: [{ variantId, sku: 'HTTP-1', quantity: 2 }] });
    });

    it('el historial se filtra por categoría y devuelve categoría, costo y saldo; una categoría inválida es 400 y una vacía se ignora', async () => {
      const range = 'startDate=2020-01-01&endDate=2100-01-01';
      const adjustments = await api('get', `/products/inventory-movements?category=ADJUSTMENT&variantId=${variantId}&${range}`, ownerToken);

      expect(adjustments.status).toBe(200);
      const rows = (adjustments.body as { data: Array<{ category: string; unitCost: number | null; balanceAfter: number | null }> }).data;
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(row).toMatchObject({ category: 'ADJUSTMENT', unitCost: expect.any(Number) as number, balanceAfter: expect.any(Number) as number });

      // cada categoría trae solo lo suyo: las ventas de esa variante no incluyen los ajustes manuales
      const sales = await api('get', `/products/inventory-movements?category=SALE&variantId=${variantId}&${range}`, ownerToken);
      const saleRows = (sales.body as { data: Array<{ category: string; reason: string }> }).data;
      expect(saleRows.length).toBeGreaterThan(0);
      for (const row of saleRows) expect(row).toMatchObject({ category: 'SALE', reason: 'VENTA' });

      expectErrorEnvelope(await api('get', `/products/inventory-movements?category=NOPE&${range}`, ownerToken), 400, 'VALIDATION_FAILED');
      expect((await api('get', `/products/inventory-movements?category=&${range}`, ownerToken)).status).toBe(200);
    });

    it('la lista de documentos: 200 con un documento por fila y sus totales; un tipo inválido es 400 y uno en blanco se ignora', async () => {
      const range = 'startDate=2020-01-01&endDate=2100-01-01';
      const listed = await api('get', `/products/inventory-documents?${range}`, ownerToken);

      expect(listed.status).toBe(200);
      const rows = (listed.body as { data: Array<{ number: string; kind: string; productsCount: number; unitsCount: number }>; meta: { total: number } }).data;
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(row).toMatchObject({ number: expect.stringMatching(/^(ENT|SAL|CNT|TRS)-\d{6}$/) as string, productsCount: expect.any(Number) as number, unitsCount: expect.any(Number) as number });

      const onlyEntries = await api('get', `/products/inventory-documents?kind=ENTRY&${range}`, ownerToken);
      for (const row of (onlyEntries.body as { data: Array<{ kind: string }> }).data) expect(row.kind).toBe('ENTRY');

      expectErrorEnvelope(await api('get', `/products/inventory-documents?kind=NOPE&${range}`, ownerToken), 400, 'VALIDATION_FAILED');
      expect((await api('get', `/products/inventory-documents?kind=&${range}`, ownerToken)).status).toBe(200);
    });

    it('un documento se abre por su id con todas sus líneas; un id inexistente es 404 y uno que no es UUID, 400', async () => {
      const created = await api('post', '/products/inventory-documents', ownerToken).send(body({ comment: 'Para abrir', lines: [{ variantId, quantity: 1 }] }));
      const id = (created.body as { id: string }).id;

      const opened = await api('get', `/products/inventory-documents/${id}`, ownerToken);
      expect(opened.status).toBe(200);
      expect(opened.body).toMatchObject({ id, kind: 'ENTRY', comment: 'Para abrir', branch: { id: branchId }, lines: [{ variantId, sku: 'HTTP-1', type: 'IN', quantity: 1 }] });

      expectErrorEnvelope(await api('get', '/products/inventory-documents/00000000-0000-4000-8000-000000000000', ownerToken), 404, 'INVENTORY_DOCUMENT_NOT_FOUND');
      expectErrorEnvelope(await api('get', '/products/inventory-documents/no-uuid', ownerToken), 400, 'BAD_REQUEST');
    });

    it('el listado de productos filtra por estado de existencias; un estado inválido es 400 y el parámetro antiguo inStockOnly sigue valiendo', async () => {
      for (const status of ['IN_STOCK', 'ZERO', 'NEGATIVE']) {
        expect((await api('get', `/products?stockStatus=${status}&branchId=${branchId}`, ownerToken)).status).toBe(200);
      }
      expectErrorEnvelope(await api('get', '/products?stockStatus=NOPE', ownerToken), 400, 'BAD_REQUEST');

      const viaNew = await api('get', `/products?stockStatus=IN_STOCK&branchId=${branchId}`, ownerToken);
      const viaOld = await api('get', `/products?inStockOnly=true&branchId=${branchId}`, ownerToken);
      expect((viaOld.body as { data: Array<{ id: string }> }).data.map((p) => p.id).sort()).toEqual((viaNew.body as { data: Array<{ id: string }> }).data.map((p) => p.id).sort());
    });

    it('el historial por HTTP muestra el documento con su número y quién lo hizo', async () => {
      const response = await api('get', `/products/inventory-movements?variantId=${variantId}&reason=DONACION&startDate=2020-01-01&endDate=2100-01-01`, ownerToken);

      expect(response.status).toBe(200);
      const [first] = (response.body as { data: Array<{ document: { number: string; userName: string } | null }> }).data;
      expect(first.document).toMatchObject({ number: expect.stringMatching(/^ENT-/) as string, userName: expect.any(String) as string });
    });

    it('una salida que no alcanza: 409 INSUFFICIENT_STOCK con las líneas que fallaron en details', async () => {
      const response = await api('post', '/products/inventory-documents', ownerToken).send(body({ kind: 'EXIT', reason: 'MERMA', lines: [{ variantId, quantity: 99999 }] }));

      expectErrorEnvelope(response, 409, 'INSUFFICIENT_STOCK');
      expect(response.body).toMatchObject({ details: { branchId, lines: [{ variantId, sku: 'HTTP-1', requested: 99999 }] } });
    });

    it('un motivo que no es manual, un tipo que no corresponde, líneas vacías o cantidades inválidas: 400', async () => {
      expectErrorEnvelope(await api('post', '/products/inventory-documents', ownerToken).send(body({ reason: 'VENTA' })), 400, 'VALIDATION_FAILED');
      expectErrorEnvelope(await api('post', '/products/inventory-documents', ownerToken).send(body({ lines: [] })), 400, 'VALIDATION_FAILED');
      expectErrorEnvelope(await api('post', '/products/inventory-documents', ownerToken).send(body({ lines: [{ variantId, quantity: 0 }] })), 400, 'VALIDATION_FAILED');
      expectErrorEnvelope(await api('post', '/products/inventory-documents', ownerToken).send(body({ lines: [{ variantId: 'no-uuid', quantity: 1 }] })), 400, 'VALIDATION_FAILED');
      expectErrorEnvelope(await api('post', '/products/inventory-documents', ownerToken).send(body({ reason: 'MERMA' })), 400, 'INVALID_MOVEMENT_REASON');
    });

    it('reenviar con el mismo clientRequestId devuelve el mismo documento', async () => {
      const clientRequestId = '7f1c6f6e-2d8e-4b7a-9d6a-3a1d3f0b9c11';
      const first = await api('post', '/products/inventory-documents', ownerToken).send(body({ clientRequestId }));
      const second = await api('post', '/products/inventory-documents', ownerToken).send(body({ clientRequestId }));

      expect(second.status).toBe(201);
      expect((second.body as { id: string }).id).toBe((first.body as { id: string }).id);
    });

    it('sin el permiso de ajustar stock: 403 PERMISSION_DENIED', async () => {
      const role = await api('post', '/roles', ownerToken).send({ name: 'Solo ver productos', permissions: [APP_PERMISSIONS.VIEW_PRODUCTS] });
      await api('post', '/users', ownerToken).send({ name: 'Bodega', username: 'bodega1', password, roleId: (role.body as { id: string }).id, branchIds: [branchId] });
      const login = await api('post', '/auth/login').send({ email: 'bodega1', password, tenantSlug: slug });
      const cashierToken = (login.body as { accessToken: string }).accessToken;

      expectErrorEnvelope(await api('post', '/products/inventory-documents', cashierToken).send(body()), 403, 'PERMISSION_DENIED');
    });

    it('el ajuste antiguo de una variante (POST /products/stock-adjustments) se retiró: 404', async () => {
      const response = await api('post', '/products/stock-adjustments', ownerToken).send({ branchId, variantId, quantity: 1, type: 'IN' });

      expect(response.status).toBe(404);
    });

    it('toda salida exige un comentario y una entrada solo si el motivo es OTRO: 400 COMMENT_REQUIRED', async () => {
      expectErrorEnvelope(await api('post', '/products/inventory-documents', ownerToken).send(body({ kind: 'EXIT', reason: 'MERMA', comment: undefined })), 400, 'COMMENT_REQUIRED');
      expectErrorEnvelope(await api('post', '/products/inventory-documents', ownerToken).send(body({ kind: 'EXIT', reason: 'PERDIDA', comment: 'ab' })), 400, 'COMMENT_REQUIRED');
      expectErrorEnvelope(await api('post', '/products/inventory-documents', ownerToken).send(body({ kind: 'ENTRY', reason: 'OTRO', comment: undefined })), 400, 'COMMENT_REQUIRED');

      const donation = await api('post', '/products/inventory-documents', ownerToken).send(body({ reason: 'DONACION', comment: undefined }));
      expect(donation.status).toBe(201);
      expect(donation.body).toMatchObject({ reason: 'DONACION', comment: null });
    });

    it('los motivos antiguos ya no se pueden elegir: 400', async () => {
      expectErrorEnvelope(await api('post', '/products/inventory-documents', ownerToken).send(body({ kind: 'EXIT', reason: 'CADUCIDAD' })), 400, 'VALIDATION_FAILED');
      expectErrorEnvelope(await api('post', '/products/inventory-documents', ownerToken).send(body({ reason: 'OTRO_INGRESO' })), 400, 'VALIDATION_FAILED');
    });

    it('el permiso depende del tipo: con solo el de salidas se puede sacar mercancía pero no meterla', async () => {
      const role = await api('post', '/roles', ownerToken).send({ name: 'Solo salidas', permissions: [APP_PERMISSIONS.VIEW_PRODUCTS, APP_PERMISSIONS.PRODUCTS_STOCK_EXIT] });
      await api('post', '/users', ownerToken).send({ name: 'Salidas', username: 'salidas1', password, roleId: (role.body as { id: string }).id, branchIds: [branchId] });
      const login = await api('post', '/auth/login').send({ email: 'salidas1', password, tenantSlug: slug });
      const token = (login.body as { accessToken: string }).accessToken;

      const exit = await api('post', '/products/inventory-documents', token).send(body({ kind: 'EXIT', reason: 'MERMA', lines: [{ variantId, quantity: 1 }] }));
      expect(exit.status).toBe(201);
      expectErrorEnvelope(await api('post', '/products/inventory-documents', token).send(body({ kind: 'ENTRY', reason: 'DONACION' })), 403, 'PERMISSION_DENIED');
    });
  });

  describe('conteo físico (POST /products/stock-counts)', () => {
    let countedVariantId: string;
    const body = (overrides: Record<string, unknown> = {}) => ({ branchId, lines: [{ variantId: countedVariantId, counted: 7, expected: 10 }], ...overrides });

    it('prepara un producto con 10 unidades', async () => {
      const product = await api('post', '/products/simple', ownerToken).send({ name: 'Contable', description: 'x', sku: 'HTTP-CNT', purchasePrice: 2, salePrice: 5, stocks: [{ branchId, quantity: 10 }] });
      expect(product.status).toBe(201);
      countedVariantId = (product.body as { variants: Array<{ id: string }> }).variants[0].id;
    });

    it('contar 7 de 10 resta 3: 201 con número CNT y la línea de salida', async () => {
      // el conteo no tiene motivo que elegir: si el cliente manda otro, el sistema pone el suyo
      const response = await api('post', '/products/stock-counts', ownerToken).send(body({ comment: 'Conteo de prueba', isOwner: true, reason: 'MERMA' }));

      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({ number: expect.stringMatching(/^CNT-\d{6}$/) as string, kind: 'COUNT', reason: 'CONTEO_FISICO', comment: 'Conteo de prueba', lines: [{ variantId: countedVariantId, sku: 'HTTP-CNT', quantity: 3, type: 'OUT' }] });
    });

    it('si el stock ya no es el que se veía: 409 STOCK_CHANGED_SINCE_COUNT con las líneas; al confirmar se aplica sobre el stock actual', async () => {
      // ahora hay 7; el usuario "veía" 10
      const stale = await api('post', '/products/stock-counts', ownerToken).send(body({ lines: [{ variantId: countedVariantId, counted: 6, expected: 10 }] }));

      expectErrorEnvelope(stale, 409, 'STOCK_CHANGED_SINCE_COUNT');
      expect(stale.body).toMatchObject({ details: { branchId, lines: [{ variantId: countedVariantId, sku: 'HTTP-CNT', expected: 10, current: 7 }] } });

      const accepted = await api('post', '/products/stock-counts', ownerToken).send(body({ lines: [{ variantId: countedVariantId, counted: 6, expected: 10 }], acceptStockChanges: true }));
      expect(accepted.status).toBe(201);
      expect(accepted.body).toMatchObject({ lines: [{ quantity: 4, type: 'OUT' }] }); // 7 − 4 = 3
    });

    it('sin diferencias: 400 COUNT_WITHOUT_DIFFERENCES; cuerpo inválido: 400', async () => {
      expectErrorEnvelope(await api('post', '/products/stock-counts', ownerToken).send(body({ lines: [{ variantId: countedVariantId, counted: 3, expected: 3 }] })), 400, 'COUNT_WITHOUT_DIFFERENCES');
      expectErrorEnvelope(await api('post', '/products/stock-counts', ownerToken).send(body({ lines: [] })), 400, 'VALIDATION_FAILED');
      expectErrorEnvelope(await api('post', '/products/stock-counts', ownerToken).send(body({ lines: [{ variantId: countedVariantId, counted: -1, expected: 3 }] })), 400, 'VALIDATION_FAILED');
    });

    it('la lista para contar trae las variantes con su existencia; los filtros vacíos se ignoran y un id inválido es 400', async () => {
      const sheet = await api('get', `/products/stock-count-sheet?branchId=${branchId}&onlyWithStock=true&categoryId=&after=&limit=100`, ownerToken);

      expect(sheet.status).toBe(200);
      const body = sheet.body as { items: Array<{ sku: string; stock: number }>; nextAfter: string | null };
      expect(body.items.find((item) => item.sku === 'HTTP-CNT')).toMatchObject({ stock: 3 });
      expect(body.items.every((item) => item.stock !== 0)).toBe(true);
      expectErrorEnvelope(await api('get', '/products/stock-count-sheet?branchId=no-es-uuid', ownerToken), 400, 'VALIDATION_FAILED');
      expectErrorEnvelope(await api('get', '/products/stock-count-sheet', ownerToken), 400, 'VALIDATION_FAILED');
    });

    it('sin el permiso de conteo: 403 PERMISSION_DENIED, aunque pueda hacer entradas y salidas', async () => {
      const role = await api('post', '/roles', ownerToken).send({ name: 'Entradas y salidas', permissions: [APP_PERMISSIONS.VIEW_PRODUCTS, APP_PERMISSIONS.PRODUCTS_STOCK_ENTRY, APP_PERMISSIONS.PRODUCTS_STOCK_EXIT] });
      await api('post', '/users', ownerToken).send({ name: 'Sin conteo', username: 'sinconteo1', password, roleId: (role.body as { id: string }).id, branchIds: [branchId] });
      const login = await api('post', '/auth/login').send({ email: 'sinconteo1', password, tenantSlug: slug });
      const token = (login.body as { accessToken: string }).accessToken;

      expectErrorEnvelope(await api('post', '/products/stock-counts', token).send(body()), 403, 'PERMISSION_DENIED');
      expectErrorEnvelope(await api('get', `/products/stock-count-sheet?branchId=${branchId}`, token), 403, 'PERMISSION_DENIED');
    });
  });

  describe('traslados entre sucursales (POST /products/stock-transfers)', () => {
    let otherBranchId: string;
    let transferVariantId: string;
    const body = (overrides: Record<string, unknown> = {}) => ({ originBranchId: branchId, destinationBranchId: otherBranchId, lines: [{ variantId: transferVariantId, quantity: 4 }], ...overrides });

    it('prepara una segunda sucursal y un producto con 10 unidades en la primera', async () => {
      const branch = await api('post', '/branches', ownerToken).send({ name: 'Sucursal Norte', address: 'Calle 2' });
      expect(branch.status).toBe(201);
      otherBranchId = (branch.body as { id: string }).id;
      const product = await api('post', '/products/simple', ownerToken).send({ name: 'Trasladable', description: 'x', sku: 'HTTP-TRS', purchasePrice: 2, salePrice: 5, stocks: [{ branchId, quantity: 10 }] });
      expect(product.status).toBe(201);
      transferVariantId = (product.body as { variants: Array<{ id: string }> }).variants[0].id;
    });

    it('traslada 4: 201 con número TRS, las dos sucursales y la línea; el stock se reparte', async () => {
      const response = await api('post', '/products/stock-transfers', ownerToken).send(body({ comment: 'Reposición semanal', isOwner: true, reason: 'MERMA' })); // el traslado no tiene motivo que elegir: el sistema pone TRASLADO

      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({ number: expect.stringMatching(/^TRS-\d{6}$/) as string, kind: 'TRANSFER', reason: 'TRASLADO', branchId, destinationBranchId: otherBranchId, comment: 'Reposición semanal', lines: [{ variantId: transferVariantId, sku: 'HTTP-TRS', quantity: 4, type: 'OUT' }] });
      const list = await api('get', `/products/pos/variants?branchId=${otherBranchId}`, ownerToken);
      expect((list.body as Array<{ sku: string; stock: number }>).find((v) => v.sku === 'HTTP-TRS')?.stock).toBe(4);
    });

    it('origen igual al destino: 400 SAME_BRANCH_TRANSFER; sin stock: 409 con las líneas; cuerpo inválido: 400', async () => {
      expectErrorEnvelope(await api('post', '/products/stock-transfers', ownerToken).send(body({ destinationBranchId: branchId })), 400, 'SAME_BRANCH_TRANSFER');
      const short = await api('post', '/products/stock-transfers', ownerToken).send(body({ lines: [{ variantId: transferVariantId, quantity: 999 }] }));
      expectErrorEnvelope(short, 409, 'INSUFFICIENT_STOCK');
      expect(short.body).toMatchObject({ details: { branchId, lines: [{ variantId: transferVariantId, sku: 'HTTP-TRS', available: 6, requested: 999 }] } });
      expectErrorEnvelope(await api('post', '/products/stock-transfers', ownerToken).send(body({ originBranchId: 'no-uuid' })), 400, 'VALIDATION_FAILED');
      expectErrorEnvelope(await api('post', '/products/stock-transfers', ownerToken).send(body({ lines: [] })), 400, 'VALIDATION_FAILED');
    });

    it('sin el permiso de traslados: 403 PERMISSION_DENIED, aunque pueda hacer entradas, salidas y conteos', async () => {
      const role = await api('post', '/roles', ownerToken).send({ name: 'Todo menos traslados', permissions: [APP_PERMISSIONS.VIEW_PRODUCTS, APP_PERMISSIONS.PRODUCTS_STOCK_ENTRY, APP_PERMISSIONS.PRODUCTS_STOCK_EXIT, APP_PERMISSIONS.PRODUCTS_STOCK_COUNT] });
      await api('post', '/users', ownerToken).send({ name: 'Sin traslados', username: 'sintraslados1', password, roleId: (role.body as { id: string }).id, branchIds: [branchId, otherBranchId] });
      const login = await api('post', '/auth/login').send({ email: 'sintraslados1', password, tenantSlug: slug });
      const token = (login.body as { accessToken: string }).accessToken;

      expectErrorEnvelope(await api('post', '/products/stock-transfers', token).send(body()), 403, 'PERMISSION_DENIED');
    });

    it('con el permiso pero sin acceso a la sucursal de destino: 403 BRANCH_ACCESS_DENIED', async () => {
      const role = await api('post', '/roles', ownerToken).send({ name: 'Traslada desde una', permissions: [APP_PERMISSIONS.VIEW_PRODUCTS, APP_PERMISSIONS.PRODUCTS_STOCK_TRANSFER] });
      await api('post', '/users', ownerToken).send({ name: 'Solo origen', username: 'soloorigen1', password, roleId: (role.body as { id: string }).id, branchIds: [branchId] });
      const login = await api('post', '/auth/login').send({ email: 'soloorigen1', password, tenantSlug: slug });
      const token = (login.body as { accessToken: string }).accessToken;

      expectErrorEnvelope(await api('post', '/products/stock-transfers', token).send(body()), 403, 'BRANCH_ACCESS_DENIED');
    });
  });
});
