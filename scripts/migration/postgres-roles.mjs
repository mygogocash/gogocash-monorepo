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
    // The migration record belongs to the migrator alone. The grant on ALL
    // TABLES above includes it, so the writes are taken back here.
    `DO $$
BEGIN
  IF to_regclass('${schema}.schema_migrations') IS NOT NULL THEN
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ${schema}.schema_migrations FROM ${[apiRwRole, ...loginRwRoles].join(", ")};
  END IF;
END
$$;`,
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
 * The logins that run the app in production: the API on rotation slot A and
 * the worker (cutover runbook, step 13). After a rotation the API runs on the
 * other slot, so callers pass the live one in `runtimeRoles`.
 */
export const DEFAULT_RUNTIME_ROLES = Object.freeze([
  ROLE_NAMES.apiA,
  ROLE_NAMES.worker,
]);

/** The two API logins that take turns at each rotation. */
const ROTATION_PAIR = Object.freeze([ROLE_NAMES.apiA, ROLE_NAMES.apiB]);

/** The logins of the matrix that work through the app group. */
const APP_LOGINS = Object.freeze(
  ROLE_MATRIX.filter((entry) =>
    entry.inherits.includes(ROLE_NAMES.apiRwGroup),
  ).map((entry) => entry.role),
);

const RELATION_KIND_LABELS = Object.freeze({
  r: "Table",
  p: "Table",
  v: "View",
  m: "Materialized view",
  S: "Sequence",
  f: "Foreign table",
});

const TABLE_PRIVILEGES = Object.freeze([
  "SELECT",
  "INSERT",
  "UPDATE",
  "DELETE",
  "TRUNCATE",
]);

/**
 * Whether `buildRoleDdl` gives the app group `privilege` on a relation:
 * SELECT, INSERT, UPDATE and DELETE on tables, views and the like, USAGE and
 * SELECT on sequences, and SELECT alone on the migration record.
 */
function groupMayHold(relname, relkind, privilege) {
  if (relkind === "S") {
    return privilege === "USAGE" || privilege === "SELECT";
  }
  if (relname === "schema_migrations") {
    return privilege === "SELECT";
  }
  return ["SELECT", "INSERT", "UPDATE", "DELETE"].includes(privilege);
}

/**
 * Privileges of `roles` on `schema.relname`, one entry per role that exists.
 * `held` lists the table-level privileges; `writes` lists every way to change
 * rows, an INSERT or UPDATE granted on a single column included. OIDs are used
 * so a missing role or table yields no row instead of an error.
 */
async function queryTablePrivileges(poolOrClient, schema, relname, roles) {
  const res = await poolOrClient.query(
    `SELECT r.rolname,
            has_table_privilege(r.oid, c.oid, 'SELECT') AS can_select,
            has_table_privilege(r.oid, c.oid, 'INSERT') AS can_insert,
            has_table_privilege(r.oid, c.oid, 'UPDATE') AS can_update,
            has_table_privilege(r.oid, c.oid, 'DELETE') AS can_delete,
            has_table_privilege(r.oid, c.oid, 'TRUNCATE') AS can_truncate,
            has_any_column_privilege(r.oid, c.oid, 'INSERT') AS can_insert_column,
            has_any_column_privilege(r.oid, c.oid, 'UPDATE') AS can_update_column
       FROM pg_class AS c
       JOIN pg_namespace AS n ON n.oid = c.relnamespace
      CROSS JOIN pg_roles AS r
      WHERE n.nspname = $1
        AND c.relname = $2
        AND r.rolname = ANY($3::text[])`,
    [schema, relname, roles],
  );
  return new Map(
    res.rows.map((row) => [
      row.rolname,
      {
        held: TABLE_PRIVILEGES.filter(
          (privilege) => row[`can_${privilege.toLowerCase()}`] === true,
        ),
        writes: [
          [row.can_insert_column, "INSERT"],
          [row.can_update_column, "UPDATE"],
          [row.can_delete, "DELETE"],
          [row.can_truncate, "TRUNCATE"],
        ]
          .filter(([held]) => held === true)
          .map(([, privilege]) => privilege),
      },
    ]),
  );
}

/**
 * Verifies the least-privilege role model on `schema` (and optionally on
 * `tableName`) from the catalog. Every statement is a plain SELECT, so it also
 * runs inside a READ ONLY transaction. A missing role is reported, not thrown.
 *
 * - The migrator, the app group, the read-only role and every runtime role
 *   exist. The group is NOLOGIN; the others are LOGIN. The other slots of the
 *   matrix may be retired (NOLOGIN or dropped) between rotations.
 * - No role of the model holds SUPERUSER, CREATEROLE, CREATEDB, REPLICATION
 *   or BYPASSRLS.
 * - Each runtime role inherits the app group and has USAGE, not CREATE, on
 *   the schema. The migrator has both; the read-only role has USAGE only.
 * - The app logins are members of the app group and of no other role; the
 *   group and the read-only role are members of none. A member can use a
 *   role's privileges or SET ROLE to it, the migrator included.
 * - No app role (the group, its logins, the read-only role) owns a table,
 *   view or sequence: the migrator owns them.
 * - No table, view or sequence grants the group's privileges to exactly one
 *   login of the rotation pair: such a grant belongs to the app group.
 * - While both logins of the pair can log in, they hold the same privileges
 *   on every table, view, sequence and column, however each one gets them (a
 *   role they belong to, a column grant): the API must work on either one.
 * - No app role holds more than the model gives it on a relation: the group
 *   and its logins read and write rows and use sequences, the read-only role
 *   only reads. Holding it through the group, or on both logins, does not
 *   make it allowed.
 * - No app role, the read-only role included, can write `schema_migrations`,
 *   not even through a grant on one column.
 *
 * @param {any} poolOrClient
 * @param {{
 *   schema?: string,
 *   migratorRole?: string,
 *   groupRole?: string,
 *   readonlyRole?: string,
 *   runtimeRoles?: readonly string[],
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
  const groupRole = assertSafePgIdentifier(
    options.groupRole ?? ROLE_NAMES.apiRwGroup,
    "groupRole",
  );
  const readonlyRole = assertSafePgIdentifier(
    options.readonlyRole ?? ROLE_NAMES.readonly,
    "readonlyRole",
  );
  const runtimeRoles = [
    ...new Set(
      (options.runtimeRoles ?? DEFAULT_RUNTIME_ROLES).map((role) =>
        assertSafePgIdentifier(role, "runtimeRole"),
      ),
    ),
  ];
  if (runtimeRoles.length === 0) {
    throw new Error("At least one runtime role is required");
  }
  // Passed as a runtime role, a fixed role would trade its own LOGIN rule for
  // the runtime one and pass the group checks against itself.
  const fixedRoles = new Map([
    [migratorRole, "the migrator"],
    [groupRole, "the app group"],
    [readonlyRole, "the read-only role"],
  ]);
  for (const role of runtimeRoles) {
    if (fixedRoles.has(role)) {
      throw new Error(
        `Runtime role ${role} is ${fixedRoles.get(role)}, not a login that runs the app`,
      );
    }
  }
  const tableName = options.tableName
    ? assertSafePgIdentifier(options.tableName, "tableName")
    : undefined;

  const violations = [];

  const expectedLogin = new Map([
    [migratorRole, true],
    [groupRole, false],
    [readonlyRole, true],
    ...runtimeRoles.map((role) => [role, true]),
  ]);
  const modelRoles = [
    ...new Set([
      ...expectedLogin.keys(),
      ...ROLE_MATRIX.map((entry) => entry.role),
    ]),
  ];
  const flagsRes = await poolOrClient.query(
    `SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolreplication,
            rolbypassrls, rolcanlogin
       FROM pg_roles
      WHERE rolname = ANY($1::text[])`,
    [modelRoles],
  );
  const flags = new Map(flagsRes.rows.map((row) => [row.rolname, row]));
  for (const [role, login] of expectedLogin) {
    const row = flags.get(role);
    if (!row) {
      violations.push(`Missing required role ${role}`);
    } else if (row.rolcanlogin !== login) {
      violations.push(`Role ${role} must be ${login ? "LOGIN" : "NOLOGIN"}`);
    }
  }
  for (const role of modelRoles) {
    const row = flags.get(role);
    if (
      row &&
      (row.rolsuper ||
        row.rolcreaterole ||
        row.rolcreatedb ||
        row.rolreplication ||
        row.rolbypassrls)
    ) {
      violations.push(`Role ${role} holds elevated cluster privilege`);
    }
  }

  const accessRes = await poolOrClient.query(
    `SELECT r.rolname,
            has_schema_privilege(r.oid, n.oid, 'USAGE') AS schema_usage,
            has_schema_privilege(r.oid, n.oid, 'CREATE') AS schema_create,
            CASE WHEN g.oid IS NULL THEN false
                 ELSE pg_has_role(r.oid, g.oid, 'USAGE') END AS inherits_group
       FROM pg_roles AS r
       JOIN pg_namespace AS n ON n.nspname = $2
       LEFT JOIN pg_roles AS g ON g.rolname = $3
      WHERE r.rolname = ANY($1::text[])`,
    [[migratorRole, readonlyRole, ...runtimeRoles], schema, groupRole],
  );
  const access = new Map(accessRes.rows.map((row) => [row.rolname, row]));
  // A role that exists but has no row here means the schema is missing.
  const accessOf = (role) =>
    flags.has(role) ? (access.get(role) ?? {}) : undefined;

  const migratorAccess = accessOf(migratorRole);
  if (
    migratorAccess &&
    (!migratorAccess.schema_usage || !migratorAccess.schema_create)
  ) {
    violations.push(
      `Migrator role ${migratorRole} lacks USAGE/CREATE on ${schema}`,
    );
  }
  const schemaUsers = [
    ["Readonly role", readonlyRole],
    ...runtimeRoles.map((role) => ["Runtime role", role]),
  ];
  for (const [label, role] of schemaUsers) {
    const roleAccess = accessOf(role);
    if (!roleAccess) continue;
    if (!roleAccess.schema_usage) {
      violations.push(`${label} ${role} lacks USAGE on ${schema}`);
    }
    if (roleAccess.schema_create) {
      violations.push(`${label} ${role} unexpectedly has CREATE on ${schema}`);
    }
  }
  for (const role of runtimeRoles) {
    const roleAccess = accessOf(role);
    if (roleAccess && !roleAccess.inherits_group) {
      violations.push(`Role ${role} does not inherit ${groupRole}`);
    }
  }

  // MEMBER counts every membership, direct or through other roles, whether it
  // passes privileges on (INHERIT) or only allows SET ROLE: a login that can
  // SET ROLE to the migrator passes the schema checks above.
  const appLogins = new Set([...runtimeRoles, ...APP_LOGINS]);
  const membershipRes = await poolOrClient.query(
    `SELECT m.rolname AS member_name, g.rolname AS granted_name
       FROM pg_roles AS m
       JOIN pg_roles AS g ON g.oid <> m.oid
      WHERE m.rolname = ANY($1::text[])
        AND pg_has_role(m.oid, g.oid, 'MEMBER')
      ORDER BY m.rolname, g.rolname`,
    [[...new Set([groupRole, readonlyRole, ...appLogins])]],
  );
  for (const row of membershipRes.rows) {
    if (row.granted_name === groupRole && appLogins.has(row.member_name)) {
      continue;
    }
    violations.push(
      `Role ${row.member_name} is a member of ${row.granted_name}: revoke the membership`,
    );
  }

  const appRoles = [...new Set([groupRole, readonlyRole, ...appLogins])];

  // An owner can do anything with what it owns, whatever the ACL says, so no
  // app role may own a relation: the migrator owns them. The checks below
  // skip a relation reported here, since changing its owner comes first.
  const ownerRes = await poolOrClient.query(
    `SELECT c.relname, c.relkind, o.rolname AS owner
       FROM pg_class AS c
       JOIN pg_namespace AS n ON n.oid = c.relnamespace
       JOIN pg_roles AS o ON o.oid = c.relowner
      WHERE n.nspname = $1
        AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
        AND o.rolname = ANY($2::text[])
      ORDER BY c.relname`,
    [schema, appRoles],
  );
  const ownedByApp = new Set();
  for (const row of ownerRes.rows) {
    ownedByApp.add(row.relname);
    const label = RELATION_KIND_LABELS[row.relkind] ?? "Relation";
    violations.push(
      `${label} ${schema}.${row.relname} is owned by ${row.owner}, an app role: make ${migratorRole} the owner`,
    );
  }

  // A privilege the group may hold, granted to one login of the pair and not
  // to the other: the grant belongs to the group. Any other privilege is
  // reported by the check of what the model allows, further down. Grants on
  // single columns are not in relacl: the comparison of the two logins
  // covers them.
  const pairRes = await poolOrClient.query(
    `WITH pair_acl AS (
       SELECT c.relname, c.relkind, acl.privilege_type,
              grantee.rolname AS grantee
         FROM pg_class AS c
         JOIN pg_namespace AS n ON n.oid = c.relnamespace
        CROSS JOIN LATERAL aclexplode(c.relacl) AS acl
         JOIN pg_roles AS grantee ON grantee.oid = acl.grantee
        WHERE n.nspname = $1
          AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
          AND grantee.rolname = ANY($2::text[])
     ),
     one_login AS (
       SELECT relname, relkind, privilege_type, min(grantee) AS grantee
         FROM pair_acl
        GROUP BY relname, relkind, privilege_type
       HAVING count(DISTINCT grantee) = 1
     )
     SELECT relname, relkind, grantee,
            array_agg(privilege_type ORDER BY privilege_type) AS privileges
       FROM one_login
      GROUP BY relname, relkind, grantee
      ORDER BY relname, grantee`,
    [schema, [...ROTATION_PAIR]],
  );
  const directGrants = new Set();
  for (const row of pairRes.rows) {
    if (ownedByApp.has(row.relname)) continue;
    const toGroup = row.privileges.filter((privilege) =>
      groupMayHold(row.relname, row.relkind, privilege),
    );
    if (toGroup.length === 0) continue;
    for (const privilege of toGroup) {
      directGrants.add(JSON.stringify([row.relname, row.grantee, privilege]));
    }
    const label = RELATION_KIND_LABELS[row.relkind] ?? "Relation";
    violations.push(
      `${label} ${schema}.${row.relname} grants ${toGroup.join(", ")} to ${row.grantee} only: move the grant to ${groupRole}`,
    );
  }

  // While both logins of the pair can log in, compare what each one can do,
  // however it gets there: a role it belongs to, or a grant on one column
  // (SELECT, INSERT and UPDATE are compared column by column; SELECT also on
  // the system columns, such as ctid, which the app reads). Only what the
  // group may hold is compared here. Skipped while one login is retired: it
  // then holds nothing by design. A difference already reported as a direct
  // grant above is not repeated.
  const pairLogins = ROTATION_PAIR.filter(
    (role) => flags.get(role)?.rolcanlogin === true,
  );
  if (pairLogins.length === ROTATION_PAIR.length) {
    const gapRes = await poolOrClient.query(
      `WITH pair AS (
         SELECT oid, rolname FROM pg_roles WHERE rolname = ANY($2::text[])
       ),
       relations AS (
         SELECT c.oid, c.relname, c.relkind
           FROM pg_class AS c
           JOIN pg_namespace AS n ON n.oid = c.relnamespace
          WHERE n.nspname = $1
            AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
       ),
       checks AS (
         SELECT rel.oid, rel.relname, rel.relkind, a.attnum,
                a.attname::text AS attname, p.privilege,
                count(*) OVER (PARTITION BY rel.oid, p.privilege) AS columns_total
           FROM relations AS rel
           JOIN pg_attribute AS a
             ON a.attrelid = rel.oid AND NOT a.attisdropped
          CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE')) AS p (privilege)
          WHERE rel.relkind <> 'S'
            AND (a.attnum > 0 OR p.privilege = 'SELECT')
         UNION ALL
         SELECT rel.oid, rel.relname, rel.relkind, NULL, NULL, 'DELETE', NULL
           FROM relations AS rel
          WHERE rel.relkind <> 'S'
         UNION ALL
         SELECT rel.oid, rel.relname, rel.relkind, NULL, NULL, p.privilege, NULL
           FROM relations AS rel
          CROSS JOIN (VALUES ('USAGE'), ('SELECT')) AS p (privilege)
          WHERE rel.relkind = 'S'
       ),
       one_slot AS (
         SELECT ch.relname, ch.relkind, ch.attnum, ch.attname, ch.privilege,
                ch.columns_total, min(r.rolname) AS holder
           FROM checks AS ch
          CROSS JOIN pair AS r
          WHERE CASE
                  WHEN ch.relkind = 'S'
                    THEN has_sequence_privilege(r.oid, ch.oid, ch.privilege)
                  WHEN ch.attnum IS NOT NULL
                    THEN has_column_privilege(r.oid, ch.oid, ch.attnum, ch.privilege)
                  ELSE has_table_privilege(r.oid, ch.oid, ch.privilege)
                END
          GROUP BY ch.oid, ch.relname, ch.relkind, ch.attnum, ch.attname,
                   ch.privilege, ch.columns_total
         HAVING count(*) = 1
       )
       SELECT relname, relkind, holder, privilege,
              array_agg(attname ORDER BY attnum)
                FILTER (WHERE attname IS NOT NULL) AS columns,
              max(columns_total) AS columns_total
         FROM one_slot
        GROUP BY relname, relkind, holder, privilege
        ORDER BY relname, holder, privilege`,
      [schema, pairLogins],
    );
    const gaps = new Map();
    for (const row of gapRes.rows) {
      if (
        ownedByApp.has(row.relname) ||
        !groupMayHold(row.relname, row.relkind, row.privilege) ||
        directGrants.has(
          JSON.stringify([row.relname, row.holder, row.privilege]),
        )
      ) {
        continue;
      }
      const key = JSON.stringify([row.relname, row.holder]);
      if (!gaps.has(key)) {
        gaps.set(key, { ...row, shown: [] });
      }
      // Name the columns unless the difference covers every column.
      const someColumns =
        Array.isArray(row.columns) &&
        row.columns.length < Number(row.columns_total);
      gaps
        .get(key)
        .shown.push(
          someColumns
            ? `${row.privilege} (${row.columns.join(", ")})`
            : row.privilege,
        );
    }
    for (const gap of gaps.values()) {
      const label = RELATION_KIND_LABELS[gap.relkind] ?? "Relation";
      const other = pairLogins.find((role) => role !== gap.holder);
      violations.push(
        `${label} ${schema}.${gap.relname} gives ${gap.shown.join(", ")} to ${gap.holder} but not to ${other}: both rotation logins must hold the same privileges`,
      );
    }
  }

  // What the model allows an app role on a relation: the group and its
  // logins read and write rows (they only read schema_migrations) and use
  // sequences; the read-only role only reads. Anything else is reported,
  // however the role holds it and whoever else holds it too. Writes on
  // schema_migrations have their own check below.
  const forbiddenRes = await poolOrClient.query(
    `WITH roles AS (
       SELECT oid, rolname, rolname = $3 AS read_only
         FROM pg_roles
        WHERE rolname = ANY($2::text[])
     ),
     relations AS (
       SELECT c.oid, c.relname, c.relkind
         FROM pg_class AS c
         JOIN pg_namespace AS n ON n.oid = c.relnamespace
        WHERE n.nspname = $1
          AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
     ),
     privileges (for_sequence, privilege) AS (
       VALUES (false, 'SELECT'), (false, 'INSERT'), (false, 'UPDATE'),
              (false, 'DELETE'), (false, 'TRUNCATE'), (false, 'REFERENCES'),
              (false, 'TRIGGER'), (false, 'MAINTAIN'),
              (true, 'USAGE'), (true, 'SELECT'), (true, 'UPDATE')
     ),
     candidates AS (
       SELECT rel.oid, rel.relname, rel.relkind, p.privilege,
              r.oid AS role_oid, r.rolname
         FROM relations AS rel
         JOIN privileges AS p ON p.for_sequence = (rel.relkind = 'S')
        CROSS JOIN roles AS r
        WHERE NOT CASE
                    WHEN r.read_only THEN p.privilege = 'SELECT'
                    WHEN rel.relkind = 'S'
                      THEN p.privilege IN ('USAGE', 'SELECT')
                    WHEN rel.relname = 'schema_migrations'
                      THEN p.privilege = 'SELECT'
                    ELSE p.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
                  END
          AND NOT (rel.relname = 'schema_migrations'
                   AND p.privilege IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'))
     )
     SELECT relname, relkind, rolname,
            array_agg(privilege ORDER BY privilege) AS privileges
       FROM candidates
      WHERE CASE
              WHEN relkind = 'S'
                THEN has_sequence_privilege(role_oid, oid, privilege)
              WHEN privilege IN ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
                THEN has_any_column_privilege(role_oid, oid, privilege)
              ELSE has_table_privilege(role_oid, oid, privilege)
            END
      GROUP BY relname, relkind, rolname
      ORDER BY relname, rolname`,
    [schema, appRoles, readonlyRole],
  );
  for (const row of forbiddenRes.rows) {
    if (ownedByApp.has(row.relname)) continue;
    const label = RELATION_KIND_LABELS[row.relkind] ?? "Relation";
    violations.push(
      `${label} ${schema}.${row.relname} gives ${row.privileges.join(", ")} to ${row.rolname}, which the role model does not allow: revoke it`,
    );
  }

  const recordPrivileges = await queryTablePrivileges(
    poolOrClient,
    schema,
    "schema_migrations",
    appRoles,
  );
  for (const role of appRoles) {
    const writes = recordPrivileges.get(role)?.writes ?? [];
    if (writes.length > 0) {
      violations.push(
        `Role ${role} can ${writes.join(", ")} on ${schema}.schema_migrations: only the migrator may write it`,
      );
    }
  }

  // The privileges the runtime roles need on one table. What they must not
  // hold is checked above for every relation.
  if (tableName) {
    const qualifiedTable = `${schema}.${tableName}`;
    const tablePrivileges = await queryTablePrivileges(
      poolOrClient,
      schema,
      tableName,
      [readonlyRole, ...runtimeRoles],
    );
    if (tablePrivileges.size === 0) {
      violations.push(`Table ${qualifiedTable} does not exist`);
    } else {
      for (const role of runtimeRoles) {
        const privileges = tablePrivileges.get(role);
        if (!privileges) continue;
        if (
          !["SELECT", "INSERT", "UPDATE", "DELETE"].every((privilege) =>
            privileges.held.includes(privilege),
          )
        ) {
          violations.push(
            `Runtime role ${role} lacks full DML on ${qualifiedTable}`,
          );
        }
      }
      const readonlyPrivileges = tablePrivileges.get(readonlyRole);
      if (readonlyPrivileges && !readonlyPrivileges.held.includes("SELECT")) {
        violations.push(
          `Readonly role ${readonlyRole} lacks SELECT on ${qualifiedTable}`,
        );
      }
    }
  }

  return { ok: violations.length === 0, violations };
}
