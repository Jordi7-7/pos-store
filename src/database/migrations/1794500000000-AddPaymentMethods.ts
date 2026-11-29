import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Métodos de pago por tienda.
 *
 * - `payment_methods`: el catálogo de cada tienda (código estable, nombre, tipo, si pide referencia, activo y orden).
 *   Toda tienda existente recibe «Efectivo» y «Tarjeta».
 * - `sale_payments` guarda además el nombre y el tipo del método en el momento del cobro; `refunds`, con qué método se
 *   devolvió el dinero. Lo existente se rellena con lo que ya ocurría: las devoluciones restaban efectivo.
 *
 * Compatible hacia atrás: las columnas nuevas admiten nulo, así que una versión anterior de la API sigue escribiendo sin
 * fallar; al leer, un nulo se interpreta según el código (y una devolución sin método, como efectivo).
 */
export class AddPaymentMethods1794500000000 implements MigrationInterface {
  name = 'AddPaymentMethods1794500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "payment_methods" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "tenant_id" uuid NOT NULL,
        "code" varchar(40) NOT NULL,
        "name" varchar(40) NOT NULL,
        "type" varchar NOT NULL,
        "requires_reference" boolean NOT NULL DEFAULT false,
        "is_active" boolean NOT NULL DEFAULT true,
        "sort_order" integer NOT NULL DEFAULT 0,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "deleted_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_payment_methods_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_payment_methods_tenant" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`CREATE UNIQUE INDEX "UQ_payment_methods_tenant_code" ON "payment_methods" ("tenant_id", "code") WHERE "deleted_at" IS NULL`);
    await queryRunner.query(`CREATE UNIQUE INDEX "UQ_payment_methods_tenant_name_ci" ON "payment_methods" ("tenant_id", LOWER("name")) WHERE "deleted_at" IS NULL`);
    await queryRunner.query(`
      INSERT INTO "payment_methods" ("tenant_id", "code", "name", "type", "sort_order")
      SELECT t."id", m."code", m."name", m."type", m."sort_order"
        FROM "tenants" t
       CROSS JOIN (VALUES ('EFECTIVO', 'Efectivo', 'CASH', 1), ('TARJETA', 'Tarjeta', 'CARD', 2)) AS m("code", "name", "type", "sort_order")
    `);

    await queryRunner.query(`ALTER TABLE "sale_payments" ADD "payment_method_name" varchar(40), ADD "payment_method_type" varchar`);
    // No se toca `updated_at`: no cambia ningún dato de la venta
    await queryRunner.query(`
      UPDATE "sale_payments" SET
        "payment_method_name" = CASE "payment_method" WHEN 'EFECTIVO' THEN 'Efectivo' WHEN 'TARJETA' THEN 'Tarjeta' ELSE LEFT("payment_method", 40) END,
        "payment_method_type" = CASE "payment_method" WHEN 'EFECTIVO' THEN 'CASH' WHEN 'TARJETA' THEN 'CARD' ELSE 'OTHER' END
    `);

    await queryRunner.query(`ALTER TABLE "refunds" ADD "payment_method" varchar, ADD "payment_method_name" varchar(40), ADD "payment_method_type" varchar`);
    await queryRunner.query(`UPDATE "refunds" SET "payment_method" = 'EFECTIVO', "payment_method_name" = 'Efectivo', "payment_method_type" = 'CASH'`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "refunds" DROP COLUMN "payment_method", DROP COLUMN "payment_method_name", DROP COLUMN "payment_method_type"`);
    await queryRunner.query(`ALTER TABLE "sale_payments" DROP COLUMN "payment_method_name", DROP COLUMN "payment_method_type"`);
    await queryRunner.query(`DROP TABLE "payment_methods"`);
  }
}
