import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { TransactionPort } from 'src/data-access/transaction.port';
import {
  MongoTransactionAdapter,
  TRANSACTION_PORT_PROVIDER,
} from 'src/data-access/transaction.mongo.adapter';
import { User } from 'src/user/schemas/user.schema';
import {
  ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER,
  MongoAccountClosurePayoutAdapter,
} from './account-closure-payout.mongo.adapter';
import { AccountClosurePayoutPort } from './account-closure-payout.port';
import { Withdraw } from './schemas/withdraw.schema';
import { WithdrawMethod } from './schemas/withdrawMethod.schema';
import { WithdrawModule } from './withdraw.module';
import { WithdrawStorePort } from './withdraw-store.port';
import { WithdrawService } from './withdraw.service';

/**
 * #6405 Part 20b fix round 1 (review L1): WithdrawService takes the cancel's
 * AccountClosurePayoutPort and TransactionPort as its last two @Optional()
 * slots, and builds its own MongoDB adapters when a module does not provide
 * them. These cases pin that WithdrawModule provides both, and that the
 * service Nest builds from WithdrawModule's own providers holds those same
 * instances, not the fallback's.
 */

type ProviderEntry = { provide?: unknown };

function withdrawModuleProviders(): unknown[] {
  return Reflect.getMetadata(MODULE_METADATA.PROVIDERS, WithdrawModule) ?? [];
}

/** WithdrawModule's own provider entry for `token`, or none. */
function moduleProviderFor(token: unknown): ProviderEntry[] {
  return withdrawModuleProviders().filter(
    (entry): entry is ProviderEntry =>
      typeof entry === 'object' &&
      entry !== null &&
      (entry as ProviderEntry).provide === token,
  );
}

describe('WithdrawModule account closure payout cancel wiring (#6405 Part 20b)', () => {
  const savedStore = process.env.DATA_STORE;

  beforeEach(() => {
    // TRANSACTION_PORT_PROVIDER answers the MongoDB adapter unless
    // DATA_STORE=postgres.
    delete process.env.DATA_STORE;
  });

  afterEach(() => {
    if (savedStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = savedStore;
  });

  it('lists ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER and TRANSACTION_PORT_PROVIDER among its providers', () => {
    expect(withdrawModuleProviders()).toEqual(
      expect.arrayContaining([
        ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER,
        TRANSACTION_PORT_PROVIDER,
      ]),
    );
    expect(moduleProviderFor(AccountClosurePayoutPort)).toEqual([
      ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER,
    ]);
    expect(moduleProviderFor(TransactionPort)).toEqual([
      TRANSACTION_PORT_PROVIDER,
    ]);
  });

  it("a Nest-built WithdrawService holds the module's closure port and transaction port instances, not its own fallbacks", async () => {
    const user = { modelName: 'User' };
    const withdraw = { modelName: 'Withdraw' };
    const withdrawMethod = { modelName: 'WithdrawMethod' };
    const connection = { name: 'stand-in connection' };
    const portTokens = new Set<unknown>([
      AccountClosurePayoutPort,
      TransactionPort,
    ]);

    const moduleRef = await Test.createTestingModule({
      providers: [
        WithdrawService,
        ...(moduleProviderFor(WithdrawStorePort) as never[]),
        // Taken from WithdrawModule's metadata, so a provider the module
        // drops is missing here too.
        ...(moduleProviderFor(AccountClosurePayoutPort) as never[]),
        ...(moduleProviderFor(TransactionPort) as never[]),
        { provide: getModelToken(User.name), useValue: user },
        { provide: getModelToken(Withdraw.name), useValue: withdraw },
        {
          provide: getModelToken(WithdrawMethod.name),
          useValue: withdrawMethod,
        },
        { provide: getConnectionToken(), useValue: connection },
      ],
    })
      // Every other dependency gets an empty stand-in. The two ports never
      // do: a port the module does not provide stays missing, so the service
      // would fall back to its own adapters.
      .useMocker((token) => (portTokens.has(token) ? undefined : {}))
      .compile();

    // A port the module does not provide reads as null here, so the
    // identity checks below fail on the service's own fallback instance.
    const provided = <T>(token: abstract new (...args: never[]) => T) => {
      try {
        return moduleRef.get<T>(token);
      } catch {
        return null;
      }
    };
    const closurePort = provided(AccountClosurePayoutPort);
    const transactionPort = provided(TransactionPort);
    const service = moduleRef.get(WithdrawService) as unknown as {
      accountClosurePayouts: unknown;
      transactions: unknown;
    };
    expect(service.accountClosurePayouts).toBe(closurePort);
    expect(service.transactions).toBe(transactionPort);

    expect(closurePort).toBeInstanceOf(MongoAccountClosurePayoutAdapter);
    expect(closurePort).toMatchObject({
      userModel: user,
      withdrawModel: withdraw,
      withdrawMethodModel: withdrawMethod,
    });
    expect(transactionPort).toBeInstanceOf(MongoTransactionAdapter);
    expect(transactionPort).toMatchObject({ connection });
  });
});
