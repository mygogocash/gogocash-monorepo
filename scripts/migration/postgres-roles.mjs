/**
 * Least-privilege PostgreSQL role provisioning, CIDR allow-list validation,
 * TLS/channel-binding verification, and zero-downtime dual-role rotation
 * helpers (#6433).
 *
 * Security invariants:
 * - Never logs or embeds database URLs, credentials, or PII in errors/output.
 * - Strictly validates all SQL identifiers against /^[a-z][a-z0-9_]{1,40}$/.
 * - Passes role passwords only via parameterized session GUC + PL/pgSQL format(%L).
 */
import { isIP } from "node:net";

export const PG_IDENTIFIER_REGEX = /^[a-z][a-z0-9_]{1,40}$/;

export const ROLE_NAMES = Object.freeze({
  migrator: "gogocash_migrator",
  apiRwGroup: "gogocash_api_rw",
  api: "gogocash_api",
  apiA: "gogocash_api_a",
  apiB: "gogocash_api_b",
  worker: "gogocash_worker",
  readonly: "gogocash_readonly",
});

export const ROLE_MATRIX = Object.freeze([
  Object.freeze({
    role: ROLE_NAMES.migrator,
    login: true,
    inherits: [],
    ddl: true,
    dml: "ALL",
    purpose: "CI migrations and schema/table DDL ownership",
  }),
  Object.freeze({
    role: ROLE_NAMES.apiRwGroup,
    login: false,
    inherits: [],
    ddl: false,
    dml: "SELECT, INSERT, UPDATE, DELETE",
    purpose: "Non-login DML group role; zero CREATE/DROP/ALTER/TRUNCATE",
  }),
  Object.freeze({
    role: ROLE_NAMES.api,
    login: true,
    inherits: [ROLE_NAMES.apiRwGroup],
    ddl: false,
    dml: "SELECT, INSERT, UPDATE, DELETE",
    purpose: "Primary runtime API service role (alias / single-slot fallback)",
  }),
  Object.freeze({
    role: ROLE_NAMES.apiA,
    login: true,
    inherits: [ROLE_NAMES.apiRwGroup],
    ddl: false,
    dml: "SELECT, INSERT, UPDATE, DELETE",
    purpose: "Dual-role rotation slot A for zero-downtime credential cutover",
  }),
  Object.freeze({
    role: ROLE_NAMES.apiB,
    login: true,
    inherits: [ROLE_NAMES.apiRwGroup],
    ddl: false,
    dml: "SELECT, INSERT, UPDATE, DELETE",
    purpose: "Dual-role rotation slot B for zero-downtime credential cutover",
  }),
  Object.freeze({
    role: ROLE_NAMES.worker,
    login: true,
    inherits: [ROLE_NAMES.apiRwGroup],
    ddl: false,
    dml: "SELECT, INSERT, UPDATE, DELETE",
    purpose: "Dedicated background/cron worker role inheriting gogocash_api_rw",
  }),
  Object.freeze({
    role: ROLE_NAMES.readonly,
    login: true,
    inherits: [],
    ddl: false,
    dml: "SELECT",
    purpose: "Read-only analytics/audit/verification queries",
  }),
]);

/**
 * Validates a PostgreSQL role or schema identifier against a strict allow-list.
 *
 * @param {string} identifier
 * @param {string} [label='identifier']
 * @returns {string}
 */
export function assertSafePgIdentifier(identifier, label = "identifier") {
  if (typeof identifier !== "string" || !PG_IDENTIFIER_REGEX.test(identifier)) {
    throw new Error(
      `Invalid PostgreSQL ${label}: expected /^[a-z][a-z0-9_]{1,40}$/`,
    );
  }
  return identifier;
}

/**
 * Validates an array of IPv4/IPv6 CIDR strings for database IP allow-listing.
 * Rejects empty lists, malformed CIDRs, missing prefixes, and open /0 blocks
 * such as 0.0.0.0/0 or ::/0.
 *
 * @param {string[]} cidrs
 * @returns {{ ok: true, cidrs: string[] }}
 */
export function validateAllowListCidrs(cidrs) {
  if (!Array.isArray(cidrs) || cidrs.length === 0) {
    throw new Error("Allow-list CIDR array must contain at least one CIDR");
  }

  const normalized = [];
  for (const raw of cidrs) {
    if (typeof raw !== "string" || raw.trim() !== raw || raw.length === 0) {
      throw new Error(
        "Allow-list entry must be a non-empty trimmed CIDR string",
      );
    }
    const slashIdx = raw.indexOf("/");
    if (slashIdx <= 0 || slashIdx !== raw.lastIndexOf("/")) {
      throw new Error(`Invalid CIDR notation: ${raw}`);
    }
    const address = raw.slice(0, slashIdx);
    const prefixText = raw.slice(slashIdx + 1);
    if (!/^(0|[1-9][0-9]{0,2})$/.test(prefixText)) {
      throw new Error(`Invalid CIDR prefix length in ${raw}`);
    }
    const ipVersion = isIP(address);
    if (ipVersion === 0) {
      throw new Error(`Invalid IP address in CIDR: ${raw}`);
    }
    const maxPrefix = ipVersion === 4 ? 32 : 128;
    const prefix = Number(prefixText);
    if (prefix === 0) {
      throw new Error(`Open /0 CIDR is forbidden in allow-list: ${raw}`);
    }
    if (prefix < 1 || prefix > maxPrefix) {
      throw new Error(
        `CIDR prefix out of range (${ipVersion === 4 ? "1-32" : "1-128"}): ${raw}`,
      );
    }
    normalized.push(`${address}/${prefix}`);
  }

  return { ok: true, cidrs: normalized };
}

/**
 * Verifies that a PostgreSQL connection URL requires full certificate checks
 * (`sslmode=verify-full`) and SCRAM channel binding (`channel_binding=require`),
 * and rejects `uselibpqcompat`. Never reflects the URL, host, user, or secret.
 *
 * @param {string} urlString
 * @returns {{ ok: true, sslmode: 'verify-full', channelBinding: 'require', hasPort: boolean }}
 */
export function verifyConnectionTlsAndChannelBinding(urlString) {
  if (typeof urlString !== "string" || urlString.length === 0) {
    throw new Error("PostgreSQL connection URL must be a non-empty string");
  }

  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    throw new Error("Invalid PostgreSQL connection URL");
  }

  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(
      "PostgreSQL connection URL must use postgres:// or postgresql://",
    );
  }
  if (
    !parsed.hostname ||
    !parsed.username ||
    !parsed.password ||
    parsed.pathname.length <= 1
  ) {
    throw new Error(
      "PostgreSQL connection URL must specify host, user, password, and database",
    );
  }
  if (parsed.searchParams.has("uselibpqcompat")) {
    throw new Error("PostgreSQL connection URL must not set uselibpqcompat");
  }
  if (parsed.searchParams.get("sslmode") !== "verify-full") {
    throw new Error(
      "PostgreSQL connection URL must specify sslmode=verify-full",
    );
  }
  if (parsed.searchParams.get("channel_binding") !== "require") {
    throw new Error(
      "PostgreSQL connection URL must specify channel_binding=require",
    );
  }

  return {
    ok: true,
    sslmode: "verify-full",
    channelBinding: "require",
    hasPort: Boolean(parsed.port),
  };
}

/**
 * Builds idempotent PostgreSQL DDL statements enforcing the least-privilege
 * role matrix on `schema`.
 *
 * @param {{
 *   schema?: string,
 *   migratorRole?: string,
 *   apiRwRole?: string,
 *   apiRole?: string,
 *   apiARole?: string,
 *   apiBRole?: string,
 *   workerRole?: string,
 *   readonlyRole?: string,
 * }} [options]
 * @returns {string[]}
 */
export function buildRoleDdl(options = {}) {
  const schema = assertSafePgIdentifier(options.schema ?? "public", "schema");
  const migratorRole = assertSafePgIdentifier(
    options.migratorRole ?? ROLE_NAMES.migrator,
    "migratorRole",
  );
  const apiRwRole = assertSafePgIdentifier(
    options.apiRwGroup ?? options.apiRwRole ?? ROLE_NAMES.apiRwGroup,
    "apiRwRole",
  );
  const apiRole = assertSafePgIdentifier(
    options.apiRole ?? ROLE_NAMES.api,
    "apiRole",
  );
  const apiARole = assertSafePgIdentifier(
    options.apiARole ?? ROLE_NAMES.apiA,
    "apiARole",
  );
  const apiBRole = assertSafePgIdentifier(
    options.apiBRole ?? ROLE_NAMES.apiB,
    "apiBRole",
  );
  const workerRole = assertSafePgIdentifier(
    options.workerRole ?? ROLE_NAMES.worker,
    "workerRole",
  );
  const readonlyRole = assertSafePgIdentifier(
    options.readonlyRole ?? ROLE_NAMES.readonly,
    "readonlyRole",
  );

  const loginRwRoles = [apiRole, apiARole, apiBRole, workerRole];
  const nonDdlRoles = [apiRwRole, ...loginRwRoles, readonlyRole];

  const ensureRoleBlock = (roleName, loginClause) => `DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${roleName}') THEN
    CREATE ROLE ${roleName} ${loginClause} NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT;
  ELSE
    ALTER ROLE ${roleName} ${loginClause} NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT;
  END IF;
END
$$;`;

  const statements = [
    ensureRoleBlock(migratorRole, "LOGIN"),
    ensureRoleBlock(apiRwRole, "NOLOGIN"),
    ...loginRwRoles.map((roleName) => ensureRoleBlock(roleName, "LOGIN")),
    ensureRoleBlock(readonlyRole, "LOGIN"),
    `GRANT ${apiRwRole} TO ${loginRwRoles.join(", ")};`,
    `DO $$
BEGIN
  IF current_user <> '${migratorRole}' THEN
    EXECUTE format('GRANT %I TO %I', '${migratorRole}', current_user);
  END IF;
END
$$;`,
    `DO $$
BEGIN
  EXECUTE format('REVOKE CREATE ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format(
    'GRANT CONNECT ON DATABASE %I TO ${[migratorRole, ...nonDdlRoles].join(", ")}',
    current_database()
  );
END
$$;`,
    `REVOKE ALL ON SCHEMA ${schema} FROM PUBLIC;`,
    `REVOKE CREATE ON SCHEMA public FROM PUBLIC;`,
    `REVOKE ALL ON ALL TABLES IN SCHEMA ${schema} FROM PUBLIC;`,
    `REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${schema} FROM PUBLIC;`,
    `GRANT USAGE, CREATE ON SCHEMA ${schema} TO ${migratorRole};`,
    `GRANT USAGE ON SCHEMA ${schema} TO ${apiRwRole}, ${readonlyRole};`,
    `REVOKE CREATE ON SCHEMA ${schema} FROM ${nonDdlRoles.join(", ")};`,
    `GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA ${schema} TO ${migratorRole};`,
    `GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA ${schema} TO ${migratorRole};`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${schema} TO ${apiRwRole};`,
    `REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA ${schema} FROM ${[apiRwRole, ...loginRwRoles].join(", ")};`,
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${schema} TO ${apiRwRole};`,
    `GRANT SELECT ON ALL TABLES IN SCHEMA ${schema} TO ${readonlyRole};`,
    `GRANT SELECT ON ALL SEQUENCES IN SCHEMA ${schema} TO ${readonlyRole};`,
    `REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA ${schema} FROM ${readonlyRole};`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${migratorRole} IN SCHEMA ${schema} GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${apiRwRole};`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${migratorRole} IN SCHEMA ${schema} GRANT USAGE, SELECT ON SEQUENCES TO ${apiRwRole};`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${migratorRole} IN SCHEMA ${schema} GRANT SELECT ON TABLES TO ${readonlyRole};`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${migratorRole} IN SCHEMA ${schema} GRANT SELECT ON SEQUENCES TO ${readonlyRole};`,
  ];

  return statements;
}

/**
 * @template T
 * @param {{ connect?: () => Promise<any>, query: (sql: string, params?: any[]) => Promise<any> }} poolOrClient
 * @param {(client: { query: (sql: string, params?: any[]) => Promise<any> }) => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function withTxClient(poolOrClient, fn) {
  const isPool = typeof poolOrClient.connect === "function";
  const client = isPool ? await poolOrClient.connect() : poolOrClient;
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Ignore rollback errors so the primary failure surfaces.
    }
    throw error;
  } finally {
    if (isPool && typeof client.release === "function") {
      client.release();
    }
  }
}

/**
 * Provisions the least-privilege role matrix inside a single transaction.
 *
 * @param {any} poolOrClient
 * @param {{
 *   schema?: string,
 *   migratorRole?: string,
 *   apiRwRole?: string,
 *   apiRole?: string,
 *   apiARole?: string,
 *   apiBRole?: string,
 *   workerRole?: string,
 *   readonlyRole?: string,
 *   transferExistingTablesToMigrator?: boolean,
 * }} [options]
 * @returns {Promise<{ ok: true, schema: string, statementsApplied: number }>}
 */
export async function provisionPostgresRoles(poolOrClient, options = {}) {
  const schema = assertSafePgIdentifier(options.schema ?? "public", "schema");
  const migratorRole = assertSafePgIdentifier(
    options.migratorRole ?? ROLE_NAMES.migrator,
    "migratorRole",
  );
  const statements = buildRoleDdl(options);
  const transferOwnership = Boolean(options.transferExistingTablesToMigrator);

  await withTxClient(poolOrClient, async (client) => {
    for (const stmt of statements) {
      await client.query(stmt);
    }

    if (transferOwnership) {
      await client.query(`DO $$
DECLARE
  rec RECORD;
BEGIN
  FOR rec IN
    SELECT tablename
      FROM pg_tables
     WHERE schemaname = '${schema}'
  LOOP
    EXECUTE format('ALTER TABLE %I.%I OWNER TO %I', '${schema}', rec.tablename, '${migratorRole}');
  END LOOP;
END
$$;`);
    }
  });

  return {
    ok: true,
    schema,
    statementsApplied: statements.length + (transferOwnership ? 1 : 0),
  };
}

/**
 * Sets a role login password using a transaction-local GUC parameter so no
 * credential literal ever appears inside SQL text.
 *
 * @param {any} poolOrClient
 * @param {string} roleName
 * @param {string} password
 * @returns {Promise<void>}
 */
export async function setRolePassword(poolOrClient, roleName, password) {
  const safeRole = assertSafePgIdentifier(roleName, "roleName");
  if (typeof password !== "string" || password.length < 16) {
    throw new Error("Role password must be a string of at least 16 characters");
  }

  await withTxClient(poolOrClient, async (client) => {
    await client.query(
      `SELECT set_config('gogocash.role_password', $1, true)`,
      [password],
    );
    await client.query(`DO $$
BEGIN
  EXECUTE format(
    'ALTER ROLE %I WITH LOGIN PASSWORD %L',
    '${safeRole}',
    current_setting('gogocash.role_password')
  );
END
$$;`);
    await client.query(`SELECT set_config('gogocash.role_password', '', true)`);
  });
}

/**
 * Prepares (creates or refreshes) a dual-role rotation login role inheriting
 * `groupRole` with least-privilege DML access on `schema`.
 *
 * @param {any} poolOrClient
 * @param {{
 *   roleName: string,
 *   password: string,
 *   groupRole?: string,
 *   schema?: string,
 * }} options
 * @returns {Promise<{ ok: true, roleName: string }>}
 */
export async function prepareRotationRole(poolOrClient, options) {
  const roleName = assertSafePgIdentifier(options?.roleName, "roleName");
  const groupRole = assertSafePgIdentifier(
    options?.groupRole ?? ROLE_NAMES.apiRwGroup,
    "groupRole",
  );
  const schema = assertSafePgIdentifier(options?.schema ?? "public", "schema");
  const password = options?.password;
  if (typeof password !== "string" || password.length < 16) {
    throw new Error("Rotation password must be at least 16 characters");
  }

  await withTxClient(poolOrClient, async (client) => {
    await client.query(`DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${roleName}') THEN
    CREATE ROLE ${roleName} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT;
  ELSE
    ALTER ROLE ${roleName} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT;
  END IF;
END
$$;`);
    await client.query(`GRANT ${groupRole} TO ${roleName};`);
    await client.query(`GRANT USAGE ON SCHEMA ${schema} TO ${roleName};`);
    await client.query(`REVOKE CREATE ON SCHEMA ${schema} FROM ${roleName};`);
    await client.query(`DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), '${roleName}');
END
$$;`);
    await client.query(
      `SELECT set_config('gogocash.role_password', $1, true)`,
      [password],
    );
    await client.query(`DO $$
BEGIN
  EXECUTE format(
    'ALTER ROLE %I WITH LOGIN PASSWORD %L',
    '${roleName}',
    current_setting('gogocash.role_password')
  );
END
$$;`);
    await client.query(`SELECT set_config('gogocash.role_password', '', true)`);
  });

  return { ok: true, roleName };
}

/**
 * Retires an outgoing dual-role rotation slot by disabling login, revoking
 * privileges/group membership, and optionally dropping the role cleanly.
 *
 * @param {any} poolOrClient
 * @param {{
 *   oldRoleName: string,
 *   groupRole?: string,
 *   schema?: string,
 *   drop?: boolean,
 * }} options
 * @returns {Promise<{ ok: true, retiredRole: string, dropped: boolean }>}
 */
export async function retireRotationRole(poolOrClient, options) {
  const oldRoleName = assertSafePgIdentifier(
    options?.oldRoleName,
    "oldRoleName",
  );
  if (oldRoleName !== ROLE_NAMES.apiA && oldRoleName !== ROLE_NAMES.apiB) {
    throw new Error(`Refusing to retire non-rotation role: ${oldRoleName}`);
  }
  const groupRole = assertSafePgIdentifier(
    options?.groupRole ?? ROLE_NAMES.apiRwGroup,
    "groupRole",
  );
  const schema = assertSafePgIdentifier(options?.schema ?? "public", "schema");
  const drop = options?.drop !== false;

  await withTxClient(poolOrClient, async (client) => {
    await client.query(`DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${oldRoleName}') THEN
    ALTER ROLE ${oldRoleName} WITH NOLOGIN;
    REVOKE ${groupRole} FROM ${oldRoleName};
    REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA ${schema} FROM ${oldRoleName};
    REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA ${schema} FROM ${oldRoleName};
    REVOKE ALL PRIVILEGES ON SCHEMA ${schema} FROM ${oldRoleName};
    EXECUTE format(
      'REVOKE ALL PRIVILEGES ON DATABASE %I FROM %I',
      current_database(),
      '${oldRoleName}'
    );
  END IF;
END
$$;`);
    if (drop) {
      await client.query(`DROP ROLE IF EXISTS ${oldRoleName};`);
    }
  });

  return { ok: true, retiredRole: oldRoleName, dropped: drop };
}

/**
 * Verifies PostgreSQL catalog privileges for migrator, API runtime, and
 * read-only roles on `schema` (and optionally `tableName`).
 *
 * @param {any} poolOrClient
 * @param {{
 *   schema?: string,
 *   migratorRole?: string,
 *   apiRole?: string,
 *   readonlyRole?: string,
 *   tableName?: string,
 * }} [options]
 * @returns {Promise<{ ok: boolean, violations: string[] }>}
 */
export async function verifyRolePrivileges(poolOrClient, options = {}) {
  const schema = assertSafePgIdentifier(options.schema ?? "public", "schema");
  const migratorRole = assertSafePgIdentifier(
    options.migratorRole ?? ROLE_NAMES.migrator,
    "migratorRole",
  );
  const apiRole = assertSafePgIdentifier(
    options.apiRole ?? ROLE_NAMES.api,
    "apiRole",
  );
  const readonlyRole = assertSafePgIdentifier(
    options.readonlyRole ?? ROLE_NAMES.readonly,
    "readonlyRole",
  );
  const tableName = options.tableName
    ? assertSafePgIdentifier(options.tableName, "tableName")
    : undefined;

  const violations = [];
  const roleFlagsRes = await poolOrClient.query(
    `SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolcanlogin
       FROM pg_roles
      WHERE rolname = ANY($1::text[])`,
    [[migratorRole, ROLE_NAMES.apiRwGroup, apiRole, readonlyRole]],
  );

  const byRole = new Map(roleFlagsRes.rows.map((r) => [r.rolname, r]));
  for (const required of [
    migratorRole,
    ROLE_NAMES.apiRwGroup,
    apiRole,
    readonlyRole,
  ]) {
    const row = byRole.get(required);
    if (!row) {
      violations.push(`Missing required role ${required}`);
      continue;
    }
    if (row.rolsuper || row.rolcreaterole || row.rolcreatedb) {
      violations.push(`Role ${required} holds elevated cluster privilege`);
    }
  }

  const schemaPrivRes = await poolOrClient.query(
    `SELECT
       has_schema_privilege($1, $4, 'USAGE') AS migrator_usage,
       has_schema_privilege($1, $4, 'CREATE') AS migrator_create,
       has_schema_privilege($2, $4, 'USAGE') AS api_usage,
       has_schema_privilege($2, $4, 'CREATE') AS api_create,
       has_schema_privilege($3, $4, 'USAGE') AS ro_usage,
       has_schema_privilege($3, $4, 'CREATE') AS ro_create`,
    [migratorRole, apiRole, readonlyRole, schema],
  );
  const sp = schemaPrivRes.rows[0];
  if (!sp.migrator_usage || !sp.migrator_create) {
    violations.push(
      `Migrator role ${migratorRole} lacks USAGE/CREATE on ${schema}`,
    );
  }
  if (!sp.api_usage) {
    violations.push(`API role ${apiRole} lacks USAGE on ${schema}`);
  }
  if (sp.api_create) {
    violations.push(`API role ${apiRole} unexpectedly has CREATE on ${schema}`);
  }
  if (!sp.ro_usage) {
    violations.push(`Readonly role ${readonlyRole} lacks USAGE on ${schema}`);
  }
  if (sp.ro_create) {
    violations.push(
      `Readonly role ${readonlyRole} unexpectedly has CREATE on ${schema}`,
    );
  }

  if (tableName) {
    const qualifiedTable = `${schema}.${tableName}`;
    const tablePrivRes = await poolOrClient.query(
      `SELECT
         has_table_privilege($1, $3, 'SELECT') AS api_select,
         has_table_privilege($1, $3, 'INSERT') AS api_insert,
         has_table_privilege($1, $3, 'UPDATE') AS api_update,
         has_table_privilege($1, $3, 'DELETE') AS api_delete,
         has_table_privilege($1, $3, 'TRUNCATE') AS api_truncate,
         has_table_privilege($2, $3, 'SELECT') AS ro_select,
         has_table_privilege($2, $3, 'INSERT') AS ro_insert,
         has_table_privilege($2, $3, 'UPDATE') AS ro_update,
         has_table_privilege($2, $3, 'DELETE') AS ro_delete,
         has_table_privilege($2, $3, 'TRUNCATE') AS ro_truncate`,
      [apiRole, readonlyRole, qualifiedTable],
    );
    const tp = tablePrivRes.rows[0];
    if (!tp.api_select || !tp.api_insert || !tp.api_update || !tp.api_delete) {
      violations.push(
        `API role ${apiRole} lacks full DML on ${qualifiedTable}`,
      );
    }
    if (tp.api_truncate) {
      violations.push(
        `API role ${apiRole} unexpectedly has TRUNCATE on ${qualifiedTable}`,
      );
    }
    if (!tp.ro_select) {
      violations.push(
        `Readonly role ${readonlyRole} lacks SELECT on ${qualifiedTable}`,
      );
    }
    if (tp.ro_insert || tp.ro_update || tp.ro_delete || tp.ro_truncate) {
      violations.push(
        `Readonly role ${readonlyRole} unexpectedly has write privilege on ${qualifiedTable}`,
      );
    }
  }

  return { ok: violations.length === 0, violations };
}
