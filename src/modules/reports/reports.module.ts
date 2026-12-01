import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CqrsModule } from '@nestjs/cqrs';
import { Sale } from '../sales/domain/entities/sale.entity';
import { SaleItem } from '../sales/domain/entities/sale-item.entity';
import { PurchaseOrder } from '../purchases/domain/entities/purchase-order.entity';
import { Expense } from '../sales/domain/entities/expense.entity';
import { ReportsController } from './infrastructure/controllers/reports.controller';
import { GetSalesCostReportHandler } from './application/queries/get-sales-cost-report/get-sales-cost-report.handler';
import { GetValuedInventoryHandler } from './application/queries/get-valued-inventory/get-valued-inventory.handler';
import { GetProductSalesReportHandler } from './application/queries/get-product-sales-report/get-product-sales-report.handler';
import { GetStockPhotosHandler } from './application/queries/get-stock-photos/get-stock-photos.handler';
import { GetProductPhotoHandler } from './application/queries/get-product-photo/get-product-photo.handler';
import { MediaModule } from '../media/media.module';

const QueryHandlers = [
  GetSalesCostReportHandler,
  GetValuedInventoryHandler,
  GetProductSalesReportHandler,
  GetStockPhotosHandler,
  GetProductPhotoHandler,
];

@Module({
  imports: [
    CqrsModule,
    MediaModule,
    TypeOrmModule.forFeature([Sale, SaleItem, PurchaseOrder, Expense]),
  ],
  providers: [...QueryHandlers],
  controllers: [ReportsController],
})
export class ReportsModule {}
