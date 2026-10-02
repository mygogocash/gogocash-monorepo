/**
 * The MongoDB driver `appName` this process announces in every connection
 * handshake (#3015 S1). The server logs it with each connection, which is how
 * the G0-b census (#3030) tells the API and the worker apart.
 *
 * Both entry points (src/main.ts and src/worker.ts) boot the same AppModule,
 * and its MongooseModule.forRoot options are built when app.module is first
 * imported, before either entry point's body runs. So the role cannot come
 * from the entry point; it comes from RAILWAY_SERVICE_NAME, which Railway
 * injects per service (`gogocash-api`, `gogocash-worker`) and which the
 * scheduler heartbeat already uses as the service identity. Precedence:
 *
 * 1. an `appName` already in MONGO_URI (the helper then sets no option),
 * 2. MONGO_APP_NAME, an operator override,
 * 3. RAILWAY_SERVICE_NAME,
 * 4. `<K_SERVICE>.cloudrun` on Cloud Run, which sets K_SERVICE, so the parked
 *    rollback host never reads as a laptop in the census,
 * 5. `gogocash-api-local`, for any other process.
 *
 * A value that is not a 1-128 character [A-Za-z0-9._-] token is ignored, never
 * repaired: 128 bytes is the handshake limit the driver truncates at, and the
 * name lands verbatim in server logs. The name is metadata only. It changes no
 * query, credential or connection behavior.
 */
type Env = Readonly<Record<string, string | undefined>>;

export const LOCAL_MONGO_APP_NAME = 'gogocash-api-local';

const APP_NAME_TOKEN = /^[A-Za-z0-9._-]{1,128}$/;

function token(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim() ?? '';
  return APP_NAME_TOKEN.test(trimmed) ? trimmed : undefined;
}

type AppNameSource = 'override' | 'railway' | 'cloudrun' | 'local';

function resolve(env: Env): { name: string; source: AppNameSource } {
  const override = token(env.MONGO_APP_NAME);
  if (override) return { name: override, source: 'override' };
  const railway = token(env.RAILWAY_SERVICE_NAME);
  if (railway) return { name: railway, source: 'railway' };
  const cloudRun = token(
    env.K_SERVICE === undefined
      ? undefined
      : `${env.K_SERVICE.trim()}.cloudrun`,
  );
  if (cloudRun) return { name: cloudRun, source: 'cloudrun' };
  return { name: LOCAL_MONGO_APP_NAME, source: 'local' };
}

export function resolveMongoAppName(env: Env = process.env): string {
  return resolve(env).name;
}

/**
 * True when the connection string's query names `appName`. The driver reads
 * URI option keys case-insensitively after percent-decoding, so this does too.
 * A `?` cannot appear unencoded before the query, so the first one starts it.
 */
export function mongoUriHasAppName(uri: string | undefined): boolean {
  const queryStart = uri?.indexOf('?') ?? -1;
  if (queryStart < 0) return false;
  const query = uri!.slice(queryStart + 1).split('#')[0];
  for (const key of new URLSearchParams(query).keys()) {
    if (key.toLowerCase() === 'appname') return true;
  }
  return false;
}

/**
 * The `appName` option to spread into a connection's options. Empty when the
 * URI already names the app: the driver lets a client option override the
 * URI's value, so setting one here would silently replace it.
 */
export function mongoAppNameOption(
  uri: string | undefined,
  env: Env = process.env,
): { appName?: string } {
  return mongoUriHasAppName(uri) ? {} : { appName: resolveMongoAppName(env) };
}

/**
 * One boot line naming what this process announces, so a deploy can be
 * checked without reading Mongo's logs. When the URI carries the name, neither
 * the URI nor its value is echoed.
 */
export function describeMongoAppName(
  uri: string | undefined = process.env.MONGO_URI,
  env: Env = process.env,
): string {
  if (mongoUriHasAppName(uri)) return 'mongo app-name=(from uri) source=uri';
  const { name, source } = resolve(env);
  return `mongo app-name=${name} source=${source}`;
}
