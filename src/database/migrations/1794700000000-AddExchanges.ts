import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Cambios de prenda.
 *
 * - `exchanges`: une la venta original, la devolución y la venta nueva de un cambio. Los importes no se repiten aquí:
 *   salen de la devolución y de la venta.
 * - `refunds.client_request_id`: un reintento de la misma devolución no devuelve otra vez.
 * - `refund_items.amount_refunded`: lo devuelto por cada línea, exacto, para el comprobante.
 *
 * Solo añade; las columnas nuevas admiten nulo, así que una versión anterior de la API sigue funcionando. Los cambios
 * hechos antes quedan como una devolución y una venta sueltas: no hay un dato fiable para unirlas.
 */
export class AddExchanges1794700000000 implements MigrationInterface {
  name = 'AddExchanges1794700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "exchanges" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "tenant_id" uuid NOT NULL,
        "branch_id" uuid NOT NULL,
        "cash_session_id" uuid NOT NULL,
        "user_id" uuid,
        "original_sale_id" uuid NOT NULL,
        "refund_id" uuid NOT NULL,
        "new_sale_id" uuid NOT NULL,
        "client_request_id" varchar(64) NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "deleted_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_exchanges_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_exchanges_tenant" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_exchanges_branch" FOREIGN KEY ("branch_id") REFERENCES "branches"("id"),
        CONSTRAINT "FK_exchanges_cash_session" FOREIGN KEY ("cash_session_id") REFERENCES "cash_sessions"("id"),
        CONSTRAINT "FK_exchanges_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL,
        CONSTRAINT "FK_exchanges_original_sale" FOREIGN KEY ("original_sale_id") REFERENCES "sales"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_exchanges_refund" FOREIGN KEY ("refund_id") REFERENCES "refunds"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_exchanges_new_sale" FOREIGN KEY ("new_sale_id") REFERENCES "sales"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`CREATE UNIQUE INDEX "UQ_exchanges_tenant_client_request" ON "exchanges" ("tenant_id", "client_request_id")`);
    await queryRunner.query(`CREATE UNIQUE INDEX "UQ_exchanges_new_sale" ON "exchanges" ("new_sale_id")`);
    await queryRunner.query(`CREATE UNIQUE INDEX "UQ_exchanges_refund" ON "exchanges" ("refund_id")`);
    await queryRunner.query(`CREATE INDEX "IDX_exchanges_original_sale" ON "exchanges" ("original_sale_id")`);

    await queryRunner.query(`ALTER TABLE "refunds" ADD "client_request_id" varchar(64)`);
    await queryRunner.query(`CREATE UNIQUE INDEX "UQ_refunds_tenant_client_request" ON "refunds" ("tenant_id", "client_request_id") WHERE "client_request_id" IS NOT NULL`);
    await queryRunner.query(`ALTER TABLE "refund_items" ADD "amount_refunded" numeric(10,2)`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "refund_items" DROP COLUMN "amount_refunded"`);
    await queryRunner.query(`DROP INDEX "UQ_refunds_tenant_client_request"`);
    await queryRunner.query(`ALTER TABLE "refunds" DROP COLUMN "client_request_id"`);
    await queryRunner.query(`DROP TABLE "exchanges"`);
  }
}
