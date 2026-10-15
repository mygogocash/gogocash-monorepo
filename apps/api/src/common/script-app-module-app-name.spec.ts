/**
 * The apps/api scripts that boot the whole AppModule connect through its
 * MongooseModule.forRoot, whose options mongoAppNameOption builds from
 * MONGO_APP_NAME when app.module is first loaded. Each of those scripts sets
 * MONGO_APP_NAME to its own `gogocash-script-<file>` name before that load
 * (#3015 G6 step 2), so its AppModule connection announces the script, not
 * `gogocash-api`, even when it runs inside the API container through
 * `railway ssh`. script-mongo-app-name.sweep.spec.ts holds the static rule for
 * every such script; this spec proves the ordering on two real scripts: one
 * that boots only AppModule and one that also opens its own connection.
 *
 * Each case loads the script in an isolated module registry with
 * MongooseModule.forRoot spied (calling through) and NestFactory stubbed, so
 * no provider is built and no connection opens.
 */
type ScriptEnv = Record<(typeof ENV_KEYS)[number], string>;

const URI = 'mongodb://127.0.0.1:27017/gogocash';
const ENV_KEYS = [
  'MONGO_URI',
  'MONGO_APP_NAME',
  'RAILWAY_SERVICE_NAME',
  'QUEST_TASK_V2_ENABLED',
] as const;

/** Runs `body` with the given env, restoring every key afterwards. */
async function withEnv(env: ScriptEnv, body: () => Promise<void>) {
  const saved = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
  // Blank, not deleted: AppModule's ConfigModule.forRoot copies a local
  // apps/api/.env into absent keys only, and the resolver ignores blanks.
  for (const key of ENV_KEYS) process.env[key] = env[key];
  try {
    await body();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/** The options of every MongooseModule.forRoot call AppModule made. */
function forRootOptions(spy: jest.SpyInstance): unknown[] {
  return spy.mock.calls.map((call) => call[1]);
}

async function settle(done: () => boolean) {
  for (let turn = 0; turn < 50 && !done(); turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe('scripts that boot AppModule announce their own Mongo appName (#3015 S2)', () => {
  it('given reconcile-quest-task-events inside the API container > then the AppModule connection announces the script', async () => {
    await withEnv(
      {
        MONGO_URI: URI,
        MONGO_APP_NAME: '',
        RAILWAY_SERVICE_NAME: 'gogocash-api',
        QUEST_TASK_V2_ENABLED: 'true',
      },
      () =>
        jest.isolateModulesAsync(async () => {
          /* eslint-disable @typescript-eslint/no-require-imports -- jest.isolateModulesAsync() needs require */
          const { MongooseModule } = require('@nestjs/mongoose');
          const { NestFactory } = require('@nestjs/core');
          const {
            legacyWriteFenceConnectionFactory,
          } = require('./migration-write-fence');
          /* eslint-enable @typescript-eslint/no-require-imports */
          const forRoot = jest.spyOn(MongooseModule, 'forRoot');
          const close = jest.fn().mockResolvedValue(undefined);
          const reconciliation = {
            requeueRetryable: jest.fn().mockResolvedValue(0),
            reconcileMissingOutbox: jest.fn().mockResolvedValue(0),
            resolveAuthoritativeQuarantine: jest.fn().mockResolvedValue(0),
          };
          const boot = jest
            .spyOn(NestFactory, 'createApplicationContext')
            .mockResolvedValue({ get: () => reconciliation, close } as never);
          const log = jest.spyOn(console, 'log').mockImplementation(() => {});
          try {
            // The script runs main() on load; it requires app.module inside.
            // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.isolateModulesAsync() needs require
            require('../../scripts/reconcile-quest-task-events');
            await settle(() => close.mock.calls.length > 0);

            expect(boot).toHaveBeenCalledTimes(1);
            expect(close).toHaveBeenCalledTimes(1);
            expect(forRootOptions(forRoot)).toEqual([
              {
                lazyConnection: true,
                appName: 'gogocash-script-reconcile-quest-task-events',
                connectionFactory: legacyWriteFenceConnectionFactory,
              },
            ]);
          } finally {
            forRoot.mockRestore();
            boot.mockRestore();
            log.mockRestore();
          }
        }),
    );
  });

  it('given map-gototrack-merchants inside the API container > then its own and its AppModule connection both announce the script', async () => {
    await withEnv(
      {
        MONGO_URI: URI,
        MONGO_APP_NAME: '',
        RAILWAY_SERVICE_NAME: 'gogocash-api',
        QUEST_TASK_V2_ENABLED: '',
      },
      () =>
        jest.isolateModulesAsync(async () => {
          /* eslint-disable @typescript-eslint/no-require-imports -- jest.isolateModulesAsync() needs require */
          const mongoose = require('mongoose');
          const { MongooseModule } = require('@nestjs/mongoose');
          const { NestFactory } = require('@nestjs/core');
          const {
            legacyWriteFenceConnectionFactory,
          } = require('./migration-write-fence');
          /* eslint-enable @typescript-eslint/no-require-imports */
          const connect = jest
            .spyOn(mongoose, 'connect')
            .mockResolvedValue(mongoose);
          const disconnect = jest
            .spyOn(mongoose, 'disconnect')
            .mockResolvedValue(undefined);
          const forRoot = jest.spyOn(MongooseModule, 'forRoot');
          // Stop at the Nest boot: by then both connections' options exist.
          const boot = jest
            .spyOn(NestFactory, 'createApplicationContext')
            .mockRejectedValue(new Error('stop before the Nest boot'));
          try {
            // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.isolateModulesAsync() needs require
            const script = require('../../scripts/map-gototrack-merchants');
            await expect(script.main(['--dry-run'])).rejects.toThrow(
              'stop before the Nest boot',
            );

            expect(connect).toHaveBeenCalledWith(URI, {
              appName: 'gogocash-script-map-gototrack-merchants',
            });
            expect(forRootOptions(forRoot)).toEqual([
              {
                lazyConnection: true,
                appName: 'gogocash-script-map-gototrack-merchants',
                connectionFactory: legacyWriteFenceConnectionFactory,
              },
            ]);
            expect(disconnect).toHaveBeenCalledTimes(1);
          } finally {
            connect.mockRestore();
            disconnect.mockRestore();
            forRoot.mockRestore();
            boot.mockRestore();
          }
        }),
    );
  });
});
