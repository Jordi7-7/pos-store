import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { Logger, HttpStatus } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { RegisterExpenseCommand } from './register-expense.command';
import { Expense } from '../../../domain/entities/expense.entity';
import { findBranchOrFail } from '../../../../branches/application/services/branch-lookup';
import { CashSession } from '../../../domain/entities/cash-session.entity';
import { CashSessionStatus } from '../../../domain/enums/cash-session-status.enum';
import { lockCashSession } from '../../services/cash-session-lock';
import { assertUserAssignedToCashRegister } from '../../services/cash-register-access';
import { AppException } from '../../../../../common/errors/app.exception';
import { ErrorCode } from '../../../../../common/errors/error-codes';

@CommandHandler(RegisterExpenseCommand)
export class RegisterExpenseHandler implements ICommandHandler<RegisterExpenseCommand> {
  private readonly logger = new Logger(RegisterExpenseHandler.name);

  constructor(private readonly entityManager: EntityManager) {}

  async execute(command: RegisterExpenseCommand): Promise<Expense> {
    const { tenantId, userId, branchId, description, amount, category, cashSessionId } = command;
    this.logger.log(`Registering expense: $${amount} (${category}) in Branch: ${branchId} for Tenant: ${tenantId}`);

    return this.entityManager.transaction(async (transactionalManager) => {
      const cashSessionRepo = transactionalManager.getRepository(CashSession);
      const expenseRepo = transactionalManager.getRepository(Expense);

      // 1. Verify branch exists and belongs to this tenant
      await findBranchOrFail(transactionalManager, tenantId, branchId);

      // 2. Verify there is an active open cash session at this branch
      //    Si el cliente indica una sesión concreta, debe ser de esta sucursal/tenant y estar abierta
      //    (antes se aceptaba cualquier ID y el gasto podía quedar en la sesión de otro tenant).
      const activeSession = await cashSessionRepo.findOne({
        where: {
          ...(cashSessionId ? { id: cashSessionId } : {}),
          branchId,
          status: CashSessionStatus.OPEN,
        },
      });
      if (!activeSession) {
        this.logger.warn(`Expense registration failed: no active open cash session found in Branch ${branchId}`);
        throw new AppException(ErrorCode.NoOpenCashSession, 'No se puede registrar el gasto porque no hay una sesión de caja abierta en esta sucursal.', HttpStatus.CONFLICT, { branchId });
      }

      await assertUserAssignedToCashRegister(transactionalManager, {
        tenantId,
        userId,
        cashRegisterId: activeSession.cashRegisterId,
        actionDescription: 'registrar gastos',
      });

      await lockCashSession(transactionalManager, activeSession.id, 'share');

      const expense = new Expense();
      expense.tenantId = tenantId;
      expense.branchId = branchId;
      expense.cashSessionId = activeSession.id;
      expense.description = description;
      expense.amount = amount;
      expense.category = category;
      expense.userId = command.userId || null;

      const savedExpense = await expenseRepo.save(expense);
      this.logger.log(`Expense registered successfully: ID ${savedExpense.id}`);

      return savedExpense;
    });
  }
}
