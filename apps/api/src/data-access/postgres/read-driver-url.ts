import type { URL } from 'node:url';

import { parse as parseConnectionString } from 'pg-connection-string';

/**
 * How `pg-connection-string` reads a URL, shared by the pool and by the
 * test helper. Node's `URL` and the driver disagree when the string holds a
 * space or a bad percent escape: the driver re-encodes it and can miss
 * `sslmode`. A query key other than `sslmode` or `channel_binding` is also
 * refused, because `pg` lets the connection string override the pool.
 */
export interface DriverUrlMessages {
  escape: string;
  keys: string;
  driverParse: string;
  driverTls: string;
  mismatch: string;
}

/** Fixed text for `POSTGRES_URL`. None of it contains the string. */
export const POSTGRES_URL_DRIVER_MESSAGES: DriverUrlMessages = {
  escape:
    'POSTGRES_URL must not hold a space or a bad percent escape: the driver would read it another way',
  keys: 'POSTGRES_URL may carry only sslmode and channel_binding in its query: anything else is refused',
  driverParse: 'the driver cannot read POSTGRES_URL',
  driverTls: 'the driver would not check the certificate for POSTGRES_URL',
  mismatch:
    'POSTGRES_URL is read differently by the driver than by Node: use a plain host, user, password and database',
};

export interface DriverPostgresTarget {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  /** Set only when `allowRootCert` accepted the file. */
  ca: string | undefined;
}

const ALLOWED_QUERY_KEYS = new Set(['sslmode', 'channel_binding']);
const CHANNEL_BINDING_VALUES = new Set(['require', 'prefer', 'disable']);
/** What the driver's parser returns besides the query keys. */
const PARSED_KEYS = new Set([
  'user',
  'password',
  'host',
  'port',
  'database',
  'ssl',
  'sslmode',
  'sslrootcert',
  'channel_binding',
]);

/**
 * A space, or a `%` that does not start a two-digit escape. The driver
 * re-encodes those and reads the query a different way than Node does.
 */
const DRIVER_REENCODES = /\s|%(?![0-9a-f]{2})/i;

/** True when the driver would re-encode the string and read it differently. */
export function driverRereadsConnectionString(value: string): boolean {
  return DRIVER_REENCODES.test(value);
}

/**
 * The driver's view of a string Node has already parsed. Throws one of
 * `messages` and never the string itself. `allowRootCert` is how the test
 * helper accepts the certificate of a server it just started; a caller that
 * always returns false refuses every `sslrootcert`.
 */
export function readDriverPostgresUrl(
  value: string,
  node: URL,
  options: {
    allowRootCert: (certPath: string) => boolean;
    messages: DriverUrlMessages;
  },
): DriverPostgresTarget {
  const { messages } = options;
  if (driverRereadsConnectionString(value)) throw new Error(messages.escape);

  let ownCertificate: string | undefined;
  for (const [key, keyValue] of node.searchParams) {
    if (key === 'sslrootcert' && options.allowRootCert(keyValue)) {
      ownCertificate = keyValue;
      continue;
    }
    if (!ALLOWED_QUERY_KEYS.has(key)) throw new Error(messages.keys);
    if (key === 'channel_binding' && !CHANNEL_BINDING_VALUES.has(keyValue)) {
      throw new Error(messages.keys);
    }
  }

  let driver: Record<string, unknown>;
  try {
    // `parse` can quote the input in its errors. That error is dropped.
    driver = parseConnectionString(value) as Record<string, unknown>;
  } catch {
    throw new Error(messages.driverParse);
  }
  for (const key of Object.keys(driver)) {
    if (!PARSED_KEYS.has(key)) throw new Error(messages.keys);
  }
  if (driver.sslrootcert !== undefined && ownCertificate === undefined) {
    throw new Error(messages.keys);
  }

  // With no `uselibpqcompat`, `pg` 8.23.1 gives `ssl = {}` for require,
  // verify-ca and verify-full: Node checks the chain and the host name.
  // Only the caller's own `ca` may be present, and nothing that turns the
  // check off.
  const ssl = driver.ssl;
  if (typeof ssl !== 'object' || ssl === null) {
    throw new Error(messages.driverTls);
  }
  const sslFields = ssl as Record<string, unknown>;
  const sslKeys = Object.keys(sslFields).filter(
    (key) => sslFields[key] !== undefined,
  );
  const expectedCa = ownCertificate !== undefined ? sslFields.ca : undefined;
  if (
    sslFields.rejectUnauthorized === false ||
    sslFields.checkServerIdentity !== undefined ||
    sslKeys.some((key) => key !== 'ca') ||
    (ownCertificate !== undefined && typeof expectedCa !== 'string') ||
    (ownCertificate === undefined && sslFields.ca !== undefined)
  ) {
    throw new Error(messages.driverTls);
  }

  let user: string;
  let password: string;
  let database: string;
  try {
    user = decodeURIComponent(node.username);
    password = decodeURIComponent(node.password);
    database = decodeURI(node.pathname.slice(1));
  } catch {
    throw new Error(messages.escape);
  }
  const host = node.hostname.replace(/^\[(.+)\]$/, '$1');
  const same =
    host !== '' &&
    user !== '' &&
    password !== '' &&
    database !== '' &&
    driver.host === host &&
    driver.user === user &&
    driver.password === password &&
    driver.database === database &&
    driver.port === node.port;
  if (!same) throw new Error(messages.mismatch);
  const port = node.port === '' ? 5432 : Number(node.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(messages.mismatch);
  }
  return {
    host,
    port,
    user,
    password,
    database,
    ca: ownCertificate !== undefined ? (expectedCa as string) : undefined,
  };
}
