// The G3 role diff (#3024; zero-loss plan G3, approved program §4 and A1.3).
//
// Three readers and one pure comparison:
//   - parseRoleManifest reads the CREATE ROLE, ALTER ROLE, GRANT and REVOKE
//     statements of packages/db/roles/roles.sql into the roles, attributes and
//     memberships a fresh apply produces. It follows PostgreSQL 17 defaults,
//     including PostgreSQL 16's rule that a membership's INHERIT option
//     defaults to the member's INHERIT attribute. Anything it cannot read
//     statically (dynamic SQL, psql meta-commands, SET ROLE, DROP ROLE) fails
//     closed instead of yielding a smaller manifest.
//   - parseRoleSnapshot reads the JSON that SNAPSHOT_QUERY prints, a SELECT
//     over pg_roles and pg_auth_members. It rejects any key the query does not
//     produce, so a snapshot can never carry rolpassword, rolconfig or the
//     VALID UNTIL timestamp.
//   - parseProviderRoles reads packages/db/roles/provider-roles.json, the
//     explicit allowlist of roles and memberships the manifest does not create.
//   - diffRoles compares them. Its result holds role names, attribute names,
//     membership options and counts only, never a value from the database.
//     PostgreSQL cannot unset VALID UNTIL once it is set, so a closed
//     break-glass leaves a bound in the past on a role that can no longer log
//     in. The diff accepts exactly that, a VALID UNTIL already past on a role
//     that is NOLOGIN in both the manifest and the snapshot, and names the
//     role; a bound still in the future, or one on a login role, is drift.
//
// Schema and table privileges are not compared. The manifest's GRANT ... ON
// statements, today only USAGE on the D1 draft schemas, are skipped here, and
// the snapshot holds no ACL, so a schema ACL changed in the database (CREATE
// granted to a role, USAGE revoked, a grant to PUBLIC) still diffs clean.
// Privileges join the diff with the table grants of D1 final (#3026).

export const ROLE_ATTRIBUTES = [
  "SUPERUSER",
  "CREATEDB",
  "CREATEROLE",
  "INHERIT",
  "LOGIN",
  "REPLICATION",
  "BYPASSRLS",
] as const;
export type RoleAttribute = (typeof ROLE_ATTRIBUTES)[number];

export interface ManifestRole {
  readonly name: string;
  readonly attributes: Readonly<Record<RoleAttribute, boolean>>;
  /** -1 means no limit, as in pg_roles.rolconnlimit. */
  readonly connectionLimit: number;
  /** Whether VALID UNTIL is set; the timestamp itself is never read. */
  readonly validUntil: boolean;
}

/** `member` is a member of `role`, with the PostgreSQL 16+ grant options. */
export interface Membership {
  readonly role: string;
  readonly member: string;
  readonly admin: boolean;
  readonly inherit: boolean;
  readonly set: boolean;
}

export interface RoleManifest {
  readonly roles: readonly ManifestRole[];
  readonly memberships: readonly Membership[];
}

/**
 * VALID UNTIL as a snapshot records it: unset, or set and already past or
 * still in the future when the snapshot was taken. The timestamp itself is
 * never read.
 */
export type ValidUntilState = "unset" | "past" | "future";
export const VALID_UNTIL_STATES: readonly ValidUntilState[] = [
  "unset",
  "past",
  "future",
];

export interface ObservedRole {
  readonly name: string;
  readonly attributes: Readonly<Record<RoleAttribute, boolean>>;
  /** -1 means no limit, as in pg_roles.rolconnlimit. */
  readonly connectionLimit: number;
  readonly validUntil: ValidUntilState;
}

/** An observed snapshot: a manifest's shape, with VALID UNTIL as a state. */
export interface RoleSnapshot {
  readonly roles: readonly ObservedRole[];
  readonly memberships: readonly Membership[];
}

export interface AllowlistedRole {
  readonly name: string;
  readonly source: string;
  readonly status: string;
}

export interface AllowlistedMembership {
  readonly role: string;
  readonly member: string;
  readonly source: string;
  readonly status: string;
}

export interface ProviderRoles {
  readonly target: string;
  readonly roles: readonly AllowlistedRole[];
  readonly memberships: readonly AllowlistedMembership[];
  /**
   * The role that applies the manifest, when it is not a superuser:
   * PostgreSQL 16+ grants it each role it creates WITH ADMIN OPTION,
   * INHERIT FALSE, SET FALSE.
   */
  readonly creatorAdminGrants: {
    readonly member: string;
    readonly source: string;
    readonly status: string;
  } | null;
}

export type RoleErrorCode =
  "MANIFEST_INVALID" | "PROVIDERS_INVALID" | "SNAPSHOT_INVALID";

export class RoleDiffError extends Error {
  readonly code: RoleErrorCode;
  constructor(code: RoleErrorCode, detail: string) {
    super(`${code} ${detail}`);
    this.name = "RoleDiffError";
    this.code = code;
  }
}

export interface MembershipKey {
  readonly role: string;
  readonly member: string;
}

export type MembershipOption = "ADMIN" | "INHERIT" | "SET";

export interface AttributeDrift {
  readonly role: string;
  readonly attribute: RoleAttribute | "CONNECTION LIMIT" | "VALID UNTIL";
  readonly expected: string;
  readonly observed: string;
}

export interface MembershipDrift {
  readonly role: string;
  readonly member: string;
  readonly option: MembershipOption;
  readonly expected: boolean;
  readonly observed: boolean;
}

export interface RoleDiff {
  readonly ok: boolean;
  readonly target: string;
  readonly counts: {
    readonly manifestRoles: number;
    readonly manifestMemberships: number;
    readonly observedRoles: number;
    readonly observedMemberships: number;
    readonly allowlistedRoles: number;
    readonly allowlistedMemberships: number;
    readonly creatorAdminGrants: number;
  };
  readonly missingRoles: readonly string[];
  readonly extraRoles: readonly string[];
  readonly attributeDrift: readonly AttributeDrift[];
  readonly missingMemberships: readonly MembershipKey[];
  readonly extraMemberships: readonly MembershipKey[];
  readonly membershipDrift: readonly MembershipDrift[];
  /**
   * Manifest roles that are NOLOGIN in the manifest and the snapshot and
   * whose VALID UNTIL has already passed: accepted, because PostgreSQL
   * cannot unset VALID UNTIL after a break-glass.
   */
  readonly expiredValidUntil: readonly string[];
  /** Observed roles the allowlist accounts for. */
  readonly allowlistedRoles: readonly AllowlistedRole[];
  /** Observed memberships the allowlist accounts for. */
  readonly allowlistedMemberships: readonly AllowlistedMembership[];
  /** Observed creator ADMIN grants on manifest roles. */
  readonly creatorAdminGrants: readonly MembershipKey[];
}

/**
 * The snapshot the diff reads (PostgreSQL 16+, for the membership options).
 * psql -X -At prints it as one JSON line. It selects role names, attribute
 * flags, the connection limit, whether VALID UNTIL is unset, past or in the
 * future, and membership options only.
 */
export const SNAPSHOT_QUERY = `-- role-diff snapshot v1 (packages/db/src/roles/role-diff.ts, #3024).
-- Value-free: no rolpassword, no rolconfig, no VALID UNTIL timestamp; only
-- whether VALID UNTIL is unset, already past or still in the future.
SELECT json_build_object(
  'snapshot_version', 1,
  'roles', COALESCE((
    SELECT json_agg(json_build_object(
      'rolname', r.rolname,
      'rolsuper', r.rolsuper,
      'rolinherit', r.rolinherit,
      'rolcreaterole', r.rolcreaterole,
      'rolcreatedb', r.rolcreatedb,
      'rolcanlogin', r.rolcanlogin,
      'rolreplication', r.rolreplication,
      'rolbypassrls', r.rolbypassrls,
      'rolconnlimit', r.rolconnlimit,
      'rolvaliduntil_state', CASE
        WHEN r.rolvaliduntil IS NULL THEN 'unset'
        WHEN r.rolvaliduntil > now() THEN 'future'
        ELSE 'past'
      END
    ) ORDER BY r.rolname)
    FROM pg_catalog.pg_roles r
  ), '[]'::json),
  'memberships', COALESCE((
    SELECT json_agg(json_build_object(
      'role', g.rolname,
      'member', m.rolname,
      'admin_option', a.admin_option,
      'inherit_option', a.inherit_option,
      'set_option', a.set_option
    ) ORDER BY g.rolname, m.rolname)
    FROM pg_catalog.pg_auth_members a
    JOIN pg_catalog.pg_roles g ON g.oid = a.roleid
    JOIN pg_catalog.pg_roles m ON m.oid = a.member
  ), '[]'::json)
) AS snapshot;
`;

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const compareKeys = (a: MembershipKey, b: MembershipKey) =>
  compareText(a.role, b.role) || compareText(a.member, b.member);
const keyOf = (role: string, member: string) => `${role}\u0000${member}`;

const SIMPLE_NAME = /^[a-z_][a-z0-9_$]*$/;
/** A role name for output: bare when it is a plain identifier, else JSON-quoted. */
export const showName = (name: string): string =>
  SIMPLE_NAME.test(name) ? name : JSON.stringify(name);

// ---------------------------------------------------------------------------
// Manifest

type Token =
  | { kind: "word"; text: string; line: number; inDo: boolean }
  | { kind: "ident"; text: string; line: number; inDo: boolean }
  | { kind: "string"; line: number; inDo: boolean }
  | { kind: "number"; text: string; line: number; inDo: boolean }
  | { kind: "punct"; text: string; line: number; inDo: boolean };

const manifestError = (rule: string, line: number, detail?: string) =>
  new RoleDiffError(
    "MANIFEST_INVALID",
    `${rule} line ${line}${detail === undefined ? "" : `: ${detail}`}`,
  );

const WORD_START = /[A-Za-z_\u0080-\uffff]/;
const WORD_PART = /[A-Za-z0-9_$\u0080-\uffff]/;

/** Tokens of `sql`, with comments dropped and DO bodies spliced in. */
function tokenize(sql: string, firstLine: number, inDo: boolean): Token[] {
  const tokens: Token[] = [];
  let line = firstLine;
  let index = 0;
  const countLines = (text: string) => {
    for (const ch of text) if (ch === "\n") line += 1;
  };
  const isWord = (token: Token | undefined, text: string) =>
    token?.kind === "word" && token.text === text;
  /** True when the string just read is the body of a DO statement. */
  const followsDo = () => {
    const last = tokens[tokens.length - 1];
    if (isWord(last, "do")) return true;
    return (
      last?.kind === "word" &&
      isWord(tokens[tokens.length - 2], "language") &&
      isWord(tokens[tokens.length - 3], "do")
    );
  };
  const pushBody = (body: string, bodyLine: number) => {
    if (followsDo()) tokens.push(...tokenize(body, bodyLine, true));
    else tokens.push({ kind: "string", line: bodyLine, inDo });
  };

  while (index < sql.length) {
    const ch = sql[index]!;
    const next = sql[index + 1];
    if (ch === "\n") {
      line += 1;
      index += 1;
    } else if (/\s/.test(ch)) {
      index += 1;
    } else if (ch === "-" && next === "-") {
      while (index < sql.length && sql[index] !== "\n") index += 1;
    } else if (ch === "/" && next === "*") {
      const start = line;
      let depth = 0;
      while (index < sql.length) {
        if (sql.startsWith("/*", index)) {
          depth += 1;
          index += 2;
        } else if (sql.startsWith("*/", index)) {
          depth -= 1;
          index += 2;
          if (depth === 0) break;
        } else {
          if (sql[index] === "\n") line += 1;
          index += 1;
        }
      }
      if (depth !== 0) throw manifestError("UNTERMINATED_COMMENT", start);
    } else if (ch === "'") {
      const start = line;
      // E'...' (an escape string) only when the E touches the quote.
      const escapes =
        /[eE]/.test(sql[index - 1] ?? "") &&
        isWord(tokens[tokens.length - 1], "e");
      if (escapes) tokens.pop();
      let body = "";
      index += 1;
      for (;;) {
        if (index >= sql.length)
          throw manifestError("UNTERMINATED_STRING", start);
        const c = sql[index]!;
        if (escapes && c === "\\") {
          body += sql.slice(index, index + 2);
          index += 2;
        } else if (c === "'" && sql[index + 1] === "'") {
          body += "'";
          index += 2;
        } else if (c === "'") {
          index += 1;
          break;
        } else {
          body += c;
          index += 1;
        }
      }
      countLines(body);
      pushBody(body, start);
    } else if (ch === '"') {
      const start = line;
      let text = "";
      index += 1;
      for (;;) {
        if (index >= sql.length)
          throw manifestError("UNTERMINATED_IDENTIFIER", start);
        const c = sql[index]!;
        if (c === '"' && sql[index + 1] === '"') {
          text += '"';
          index += 2;
        } else if (c === '"') {
          index += 1;
          break;
        } else {
          text += c;
          index += 1;
        }
      }
      countLines(text);
      if (text === "") throw manifestError("EMPTY_IDENTIFIER", start);
      tokens.push({ kind: "ident", text, line: start, inDo });
    } else if (ch === "$") {
      const tag = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(
        sql.slice(index),
      )?.[0];
      if (tag === undefined) throw manifestError("UNSUPPORTED_PARAMETER", line);
      const start = line;
      const end = sql.indexOf(tag, index + tag.length);
      if (end < 0) throw manifestError("UNTERMINATED_DOLLAR_QUOTE", start);
      const body = sql.slice(index + tag.length, end);
      index = end + tag.length;
      countLines(body);
      pushBody(body, start);
    } else if (ch === "\\") {
      throw manifestError("PSQL_META", line, "psql meta-commands are not SQL");
    } else if (WORD_START.test(ch)) {
      let end = index + 1;
      while (end < sql.length && WORD_PART.test(sql[end]!)) end += 1;
      tokens.push({
        kind: "word",
        text: sql.slice(index, end).toLowerCase(),
        line,
        inDo,
      });
      index = end;
    } else if (/[0-9]/.test(ch)) {
      let end = index + 1;
      while (end < sql.length && /[0-9]/.test(sql[end]!)) end += 1;
      tokens.push({ kind: "number", text: sql.slice(index, end), line, inDo });
      index = end;
    } else {
      tokens.push({ kind: "punct", text: ch, line, inDo });
      index += 1;
    }
  }
  return tokens;
}

/** Keywords that start a role-list option or end a role list. */
const NOT_A_ROLE = new Set([
  "current_user",
  "session_user",
  "current_role",
  "public",
  "none",
  "user",
  "all",
  "with",
  "granted",
  "to",
  "from",
  "cascade",
  "restrict",
]);

const ATTRIBUTE_WORDS = new Map<string, [RoleAttribute, boolean]>(
  ROLE_ATTRIBUTES.flatMap((attribute): [string, [RoleAttribute, boolean]][] => [
    [attribute.toLowerCase(), [attribute, true]],
    [`no${attribute.toLowerCase()}`, [attribute, false]],
  ]),
);

interface MutableRole {
  name: string;
  attributes: Record<RoleAttribute, boolean>;
  connectionLimit: number;
  validUntil: boolean;
}

class ManifestReader {
  private readonly roles = new Map<string, MutableRole>();
  private readonly memberships = new Map<string, Membership>();
  private tokens: Token[] = [];
  private at = 0;

  read(sql: string): RoleManifest {
    const all = tokenize(sql, 1, false);
    let segment: Token[] = [];
    for (const token of all) {
      if (token.kind === "punct" && token.text === ";") {
        this.segment(segment);
        segment = [];
      } else segment.push(token);
    }
    this.segment(segment);
    if (this.roles.size === 0) {
      throw manifestError("NO_ROLES", 1, "the manifest creates no role");
    }
    return {
      roles: [...this.roles.values()]
        .sort((a, b) => compareText(a.name, b.name))
        .map((role) => ({ ...role, attributes: { ...role.attributes } })),
      memberships: [...this.memberships.values()].sort(compareKeys),
    };
  }

  /**
   * One `;`-terminated segment. A statement starts at the segment start or,
   * inside a DO body, after BEGIN, THEN, ELSE or LOOP.
   */
  private segment(tokens: Token[]): void {
    for (let start = 0; start < tokens.length; start += 1) {
      const previous = tokens[start - 1];
      const isStart =
        start === 0 ||
        (tokens[start]!.inDo &&
          previous?.kind === "word" &&
          ["begin", "then", "else", "loop"].includes(previous.text));
      if (!isStart) continue;
      this.tokens = tokens.slice(start);
      this.at = 0;
      if (this.statement()) return;
    }
  }

  private peek(offset = 0): Token | undefined {
    return this.tokens[this.at + offset];
  }
  private line(): number {
    return (this.peek() ?? this.tokens[this.tokens.length - 1])?.line ?? 0;
  }
  private isWord(text: string, offset = 0): boolean {
    const token = this.peek(offset);
    return token?.kind === "word" && token.text === text;
  }
  private takeWord(text: string): boolean {
    if (!this.isWord(text)) return false;
    this.at += 1;
    return true;
  }
  private done(): boolean {
    return this.at >= this.tokens.length;
  }
  private takeComma(): boolean {
    const token = this.peek();
    if (token?.kind === "punct" && token.text === ",") {
      this.at += 1;
      return true;
    }
    return false;
  }

  /** Reads a statement at the cursor; false when it is not a role statement. */
  private statement(): boolean {
    const first = this.peek();
    if (first?.kind !== "word") return false;
    const second = this.peek(1);
    const secondWord = second?.kind === "word" ? second.text : "";
    switch (first.text) {
      case "create":
        if (secondWord === "role" || secondWord === "user") {
          this.at += 2;
          this.createRole(secondWord === "user");
          return true;
        }
        if (secondWord === "group")
          throw manifestError("UNSUPPORTED", first.line, "CREATE GROUP");
        return false;
      case "alter":
        if (secondWord === "role" || secondWord === "user") {
          this.at += 2;
          this.alterRole();
          return true;
        }
        if (secondWord === "group")
          throw manifestError("UNSUPPORTED", first.line, "ALTER GROUP");
        return false;
      case "grant":
        this.at += 1;
        this.grant();
        return true;
      case "revoke":
        this.at += 1;
        this.revoke();
        return true;
      case "drop":
        if (["role", "user", "group", "owned"].includes(secondWord)) {
          throw manifestError(
            "UNSUPPORTED",
            first.line,
            `DROP ${secondWord.toUpperCase()}`,
          );
        }
        return false;
      case "reassign":
        throw manifestError("UNSUPPORTED", first.line, "REASSIGN OWNED");
      case "set":
      case "reset": {
        const third = this.peek(2);
        const thirdWord = third?.kind === "word" ? third.text : "";
        if (
          secondWord === "role" ||
          (secondWord === "session" && thirdWord === "authorization") ||
          ((secondWord === "local" || secondWord === "session") &&
            thirdWord === "role")
        ) {
          throw manifestError(
            "UNSUPPORTED",
            first.line,
            `${first.text.toUpperCase()} ROLE`,
          );
        }
        return false;
      }
      case "execute":
        if (first.inDo) {
          throw manifestError(
            "DYNAMIC_SQL",
            first.line,
            "EXECUTE in a DO block cannot be read statically",
          );
        }
        return false;
      default:
        return false;
    }
  }

  private roleName(): string {
    const token = this.peek();
    const line = this.line();
    let name: string;
    if (token?.kind === "ident") name = token.text;
    else if (token?.kind === "word" && !NOT_A_ROLE.has(token.text))
      name = token.text;
    else throw manifestError("ROLE_NAME_EXPECTED", line);
    this.at += 1;
    if (Buffer.byteLength(name, "utf8") > 63) {
      throw manifestError(
        "ROLE_NAME_TOO_LONG",
        line,
        showName(name.slice(0, 20)),
      );
    }
    return name;
  }

  private roleList(): string[] {
    const names = [this.roleName()];
    while (this.takeComma()) names.push(this.roleName());
    return names;
  }

  private known(name: string, line: number): MutableRole {
    const role = this.roles.get(name);
    if (role === undefined)
      throw manifestError("UNKNOWN_ROLE", line, showName(name));
    return role;
  }

  /** A group a manifest role may join: a manifest role or a predefined pg_ role. */
  private checkGroup(name: string, line: number): void {
    if (!name.startsWith("pg_")) this.known(name, line);
  }

  private addMembership(
    role: string,
    member: string,
    options: { admin?: boolean; inherit?: boolean; set?: boolean },
    line: number,
  ): void {
    this.checkGroup(role, line);
    const memberRole = this.known(member, line);
    if (role === member)
      throw manifestError("SELF_MEMBERSHIP", line, showName(role));
    const key = keyOf(role, member);
    const existing = this.memberships.get(key);
    this.memberships.set(key, {
      role,
      member,
      admin: options.admin ?? existing?.admin ?? false,
      inherit:
        options.inherit ?? existing?.inherit ?? memberRole.attributes.INHERIT,
      set: options.set ?? existing?.set ?? true,
    });
  }

  /**
   * Role options shared by CREATE ROLE and ALTER ROLE. Returns the membership
   * clauses (CREATE only) for the caller to apply once the role exists.
   */
  private roleOptions(
    role: MutableRole,
    allowMembership: boolean,
  ): { kind: "in" | "role" | "admin"; names: string[]; line: number }[] {
    const clauses: {
      kind: "in" | "role" | "admin";
      names: string[];
      line: number;
    }[] = [];
    this.takeWord("with");
    while (!this.done()) {
      const token = this.peek()!;
      const line = token.line;
      if (token.kind !== "word")
        throw manifestError("ROLE_OPTION_UNKNOWN", line, showName(role.name));
      const attribute = ATTRIBUTE_WORDS.get(token.text);
      if (attribute !== undefined) {
        role.attributes[attribute[0]] = attribute[1];
        this.at += 1;
      } else if (
        token.text === "password" ||
        ((token.text === "encrypted" || token.text === "unencrypted") &&
          this.isWord("password", 1))
      ) {
        throw manifestError(
          "PASSWORD",
          line,
          `${showName(role.name)}: a manifest never sets a PASSWORD`,
        );
      } else if (token.text === "connection" && this.isWord("limit", 1)) {
        this.at += 2;
        let sign = 1;
        const maybeMinus = this.peek();
        if (maybeMinus?.kind === "punct" && maybeMinus.text === "-") {
          sign = -1;
          this.at += 1;
        }
        const number = this.peek();
        if (number?.kind !== "number")
          throw manifestError(
            "CONNECTION_LIMIT_INVALID",
            line,
            showName(role.name),
          );
        role.connectionLimit = sign * Number(number.text);
        this.at += 1;
      } else if (token.text === "valid" && this.isWord("until", 1)) {
        this.at += 2;
        if (this.peek()?.kind !== "string")
          throw manifestError("VALID_UNTIL_INVALID", line, showName(role.name));
        role.validUntil = true;
        this.at += 1;
      } else if (token.text === "sysid" && this.peek(1)?.kind === "number") {
        this.at += 2;
      } else if (
        allowMembership &&
        token.text === "in" &&
        (this.isWord("role", 1) || this.isWord("group", 1))
      ) {
        this.at += 2;
        clauses.push({ kind: "in", names: this.roleList(), line });
      } else if (
        allowMembership &&
        (token.text === "role" || token.text === "user")
      ) {
        this.at += 1;
        clauses.push({ kind: "role", names: this.roleList(), line });
      } else if (allowMembership && token.text === "admin") {
        this.at += 1;
        clauses.push({ kind: "admin", names: this.roleList(), line });
      } else {
        throw manifestError(
          "ROLE_OPTION_UNKNOWN",
          line,
          `${showName(role.name)} ${token.text.toUpperCase().slice(0, 32)}`,
        );
      }
    }
    return clauses;
  }

  private createRole(isUser: boolean): void {
    const line = this.line();
    const name = this.roleName();
    if (name.startsWith("pg_") || name === "public" || name === "none") {
      throw manifestError(
        "ROLE_RESERVED",
        line,
        `${showName(name)}: PostgreSQL reserves this name`,
      );
    }
    if (this.roles.has(name))
      throw manifestError("DUPLICATE_ROLE", line, showName(name));
    const role: MutableRole = {
      name,
      attributes: {
        SUPERUSER: false,
        CREATEDB: false,
        CREATEROLE: false,
        INHERIT: true,
        LOGIN: isUser,
        REPLICATION: false,
        BYPASSRLS: false,
      },
      connectionLimit: -1,
      validUntil: false,
    };
    const clauses = this.roleOptions(role, true);
    this.roles.set(name, role);
    for (const clause of clauses) {
      for (const other of clause.names) {
        if (clause.kind === "in")
          this.addMembership(other, name, {}, clause.line);
        else if (clause.kind === "role")
          this.addMembership(name, other, {}, clause.line);
        else this.addMembership(name, other, { admin: true }, clause.line);
      }
    }
  }

  private alterRole(): void {
    const line = this.line();
    if (
      this.isWord("current_user") ||
      this.isWord("session_user") ||
      this.isWord("current_role") ||
      this.isWord("all")
    ) {
      if (
        this.isWord("set", 1) ||
        this.isWord("reset", 1) ||
        this.isWord("in", 1)
      )
        return;
      throw manifestError("UNSUPPORTED", line, "ALTER ROLE needs a named role");
    }
    const name = this.roleName();
    // Role configuration (ALTER ROLE ... SET / RESET / IN DATABASE) is not compared.
    if (this.isWord("set") || this.isWord("reset") || this.isWord("in")) return;
    if (this.isWord("rename"))
      throw manifestError("UNSUPPORTED", line, "ALTER ROLE ... RENAME");
    const role = this.known(name, line);
    this.roleOptions(role, false);
  }

  /** True when the statement has ON before `until`: a privilege grant or revoke. */
  private isPrivilegeStatement(until: string): boolean {
    for (let offset = 0; this.peek(offset) !== undefined; offset += 1) {
      if (this.isWord(until, offset)) return false;
      if (this.isWord("on", offset)) return true;
    }
    return false;
  }

  private grant(): void {
    const line = this.line();
    if (this.isPrivilegeStatement("to")) return;
    const roles = this.roleList();
    if (!this.takeWord("to"))
      throw manifestError("GRANT_INVALID", line, "expected TO");
    const members = this.roleList();
    const options: { admin?: boolean; inherit?: boolean; set?: boolean } = {};
    if (this.takeWord("with")) {
      do {
        const token = this.peek();
        const value = this.peek(1);
        const which = token?.kind === "word" ? token.text : "";
        if (
          !["admin", "inherit", "set"].includes(which) ||
          value?.kind !== "word"
        ) {
          throw manifestError("GRANT_OPTION_UNKNOWN", line);
        }
        let flag: boolean;
        if (value.text === "option" || value.text === "true") flag = true;
        else if (value.text === "false") flag = false;
        else throw manifestError("GRANT_OPTION_UNKNOWN", line);
        options[which as "admin" | "inherit" | "set"] = flag;
        this.at += 2;
      } while (this.takeComma());
    }
    if (this.takeWord("granted")) {
      if (!this.takeWord("by"))
        throw manifestError("GRANT_INVALID", line, "expected BY");
      this.at += 1;
    }
    if (!this.done())
      throw manifestError(
        "GRANT_INVALID",
        line,
        "unexpected text after the grant",
      );
    for (const role of roles) {
      for (const member of members)
        this.addMembership(role, member, options, line);
    }
  }

  private revoke(): void {
    const line = this.line();
    if (this.isPrivilegeStatement("from")) return;
    let option: "admin" | "inherit" | "set" | null = null;
    for (const which of ["admin", "inherit", "set"] as const) {
      if (
        this.isWord(which) &&
        this.isWord("option", 1) &&
        this.isWord("for", 2)
      ) {
        option = which;
        this.at += 3;
      }
    }
    const roles = this.roleList();
    if (!this.takeWord("from"))
      throw manifestError("REVOKE_INVALID", line, "expected FROM");
    const members = this.roleList();
    if (this.takeWord("granted")) {
      if (!this.takeWord("by"))
        throw manifestError("REVOKE_INVALID", line, "expected BY");
      this.at += 1;
    }
    if (!this.takeWord("cascade")) this.takeWord("restrict");
    if (!this.done())
      throw manifestError(
        "REVOKE_INVALID",
        line,
        "unexpected text after the revoke",
      );
    for (const role of roles) {
      for (const member of members) {
        this.checkGroup(role, line);
        this.known(member, line);
        const key = keyOf(role, member);
        const existing = this.memberships.get(key);
        if (existing === undefined) continue;
        if (option === null) this.memberships.delete(key);
        else this.memberships.set(key, { ...existing, [option]: false });
      }
    }
  }
}

/** The roles, attributes and memberships a fresh apply of `sql` produces. */
export function parseRoleManifest(sql: string): RoleManifest {
  return new ManifestReader().read(sql);
}

// ---------------------------------------------------------------------------
// Snapshot and allowlist

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A key for an error message: printed only when it is a plain identifier. */
const showKey = (key: string) =>
  /^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(key) ? key : "<non-identifier key>";

function checkKeys(
  code: RoleErrorCode,
  at: string,
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (!isRecord(value)) throw new RoleDiffError(code, `${at} is not an object`);
  for (const key of Object.keys(value)) {
    if (!required.includes(key) && !optional.includes(key)) {
      throw new RoleDiffError(code, `${at} unknown key ${showKey(key)}`);
    }
  }
  for (const key of required) {
    if (!(key in value))
      throw new RoleDiffError(code, `${at} missing key ${key}`);
  }
  return value;
}

function expectType<T>(
  code: RoleErrorCode,
  at: string,
  value: unknown,
  check: (value: unknown) => value is T,
  what: string,
): T {
  if (!check(value)) throw new RoleDiffError(code, `${at} is not ${what}`);
  return value;
}
const isBoolean = (value: unknown): value is boolean =>
  typeof value === "boolean";
const isName = (value: unknown): value is string =>
  typeof value === "string" &&
  value !== "" &&
  Buffer.byteLength(value, "utf8") <= 63;
const isInteger = (value: unknown): value is number => Number.isInteger(value);
const isText = (value: unknown): value is string =>
  typeof value === "string" && value !== "";
const isValidUntilState = (value: unknown): value is ValidUntilState =>
  VALID_UNTIL_STATES.includes(value as ValidUntilState);

const SNAPSHOT_ROLE_FLAGS: readonly [string, RoleAttribute][] = [
  ["rolsuper", "SUPERUSER"],
  ["rolinherit", "INHERIT"],
  ["rolcreaterole", "CREATEROLE"],
  ["rolcreatedb", "CREATEDB"],
  ["rolcanlogin", "LOGIN"],
  ["rolreplication", "REPLICATION"],
  ["rolbypassrls", "BYPASSRLS"],
];
const SNAPSHOT_ROLE_KEYS = [
  "rolname",
  ...SNAPSHOT_ROLE_FLAGS.map(([key]) => key),
  "rolconnlimit",
  "rolvaliduntil_state",
];
const SNAPSHOT_MEMBERSHIP_KEYS = [
  "role",
  "member",
  "admin_option",
  "inherit_option",
  "set_option",
];

/**
 * The SNAPSHOT_QUERY output. Any other key fails, so a snapshot taken with a
 * broader query (pg_authid, SELECT *) is refused rather than diffed. Rows for
 * one membership from several grantors are merged: an option holds if any
 * grant holds it.
 */
export function parseRoleSnapshot(value: unknown): RoleSnapshot {
  const code = "SNAPSHOT_INVALID";
  const top = checkKeys(code, "snapshot", value, [
    "snapshot_version",
    "roles",
    "memberships",
  ]);
  if (top.snapshot_version !== 1) {
    throw new RoleDiffError(
      code,
      "snapshot_version is not 1: run role-diff --print-query again",
    );
  }
  const roles = new Map<string, ObservedRole>();
  expectType(code, "roles", top.roles, Array.isArray, "an array").forEach(
    (row: unknown, index) => {
      const at = `roles[${index}]`;
      const record = checkKeys(code, at, row, SNAPSHOT_ROLE_KEYS);
      const name = expectType(
        code,
        `${at}.rolname`,
        record.rolname,
        isName,
        "a role name",
      );
      const attributes = {} as Record<RoleAttribute, boolean>;
      for (const [key, attribute] of SNAPSHOT_ROLE_FLAGS) {
        attributes[attribute] = expectType(
          code,
          `${at}.${key}`,
          record[key],
          isBoolean,
          "a boolean",
        );
      }
      if (roles.has(name))
        throw new RoleDiffError(code, `DUPLICATE_ROLE ${showName(name)}`);
      roles.set(name, {
        name,
        attributes,
        connectionLimit: expectType(
          code,
          `${at}.rolconnlimit`,
          record.rolconnlimit,
          isInteger,
          "an integer",
        ),
        validUntil: expectType(
          code,
          `${at}.rolvaliduntil_state`,
          record.rolvaliduntil_state,
          isValidUntilState,
          "unset, past or future",
        ),
      });
    },
  );
  const memberships = new Map<string, Membership>();
  expectType(
    code,
    "memberships",
    top.memberships,
    Array.isArray,
    "an array",
  ).forEach((row: unknown, index) => {
    const at = `memberships[${index}]`;
    const record = checkKeys(code, at, row, SNAPSHOT_MEMBERSHIP_KEYS);
    const role = expectType(
      code,
      `${at}.role`,
      record.role,
      isName,
      "a role name",
    );
    const member = expectType(
      code,
      `${at}.member`,
      record.member,
      isName,
      "a role name",
    );
    for (const name of [role, member]) {
      if (!roles.has(name))
        throw new RoleDiffError(code, `${at} UNKNOWN_ROLE ${showName(name)}`);
    }
    const admin = expectType(
      code,
      `${at}.admin_option`,
      record.admin_option,
      isBoolean,
      "a boolean",
    );
    const inherit = expectType(
      code,
      `${at}.inherit_option`,
      record.inherit_option,
      isBoolean,
      "a boolean",
    );
    const set = expectType(
      code,
      `${at}.set_option`,
      record.set_option,
      isBoolean,
      "a boolean",
    );
    const key = keyOf(role, member);
    const existing = memberships.get(key);
    memberships.set(key, {
      role,
      member,
      admin: admin || (existing?.admin ?? false),
      inherit: inherit || (existing?.inherit ?? false),
      set: set || (existing?.set ?? false),
    });
  });
  return {
    roles: [...roles.values()].sort((a, b) => compareText(a.name, b.name)),
    memberships: [...memberships.values()].sort(compareKeys),
  };
}

const STATUS = /^(?:UNVERIFIED|VERIFIED)$/i;
export const isUnverified = (status: string) =>
  status.toUpperCase() === "UNVERIFIED";

/** packages/db/roles/provider-roles.json: every entry carries a status label. */
export function parseProviderRoles(value: unknown): ProviderRoles {
  const code = "PROVIDERS_INVALID";
  const top = checkKeys(
    code,
    "allowlist",
    value,
    ["version", "target", "roles"],
    ["_comment", "memberships", "creator_admin_grants"],
  );
  if (top.version !== 1) throw new RoleDiffError(code, "version is not 1");
  const target = expectType(code, "target", top.target, isText, "a string");
  const label = (at: string, record: Record<string, unknown>) => ({
    source: expectType(code, `${at}.source`, record.source, isText, "a string"),
    status: expectType(
      code,
      `${at}.status`,
      record.status,
      (status): status is string =>
        typeof status === "string" && STATUS.test(status),
      "UNVERIFIED or verified",
    ),
  });

  const roles = new Map<string, AllowlistedRole>();
  expectType(code, "roles", top.roles, Array.isArray, "an array").forEach(
    (row: unknown, index) => {
      const at = `roles[${index}]`;
      const record = checkKeys(
        code,
        at,
        row,
        ["name", "source", "status"],
        ["use", "evidence"],
      );
      const name = expectType(
        code,
        `${at}.name`,
        record.name,
        isName,
        "a role name",
      );
      if (roles.has(name))
        throw new RoleDiffError(code, `DUPLICATE_ROLE ${showName(name)}`);
      roles.set(name, { name, ...label(at, record) });
    },
  );

  const memberships = new Map<string, AllowlistedMembership>();
  expectType(
    code,
    "memberships",
    top.memberships ?? [],
    Array.isArray,
    "an array",
  ).forEach((row: unknown, index) => {
    const at = `memberships[${index}]`;
    const record = checkKeys(
      code,
      at,
      row,
      ["role", "member", "source", "status"],
      ["evidence"],
    );
    const role = expectType(
      code,
      `${at}.role`,
      record.role,
      isName,
      "a role name",
    );
    const member = expectType(
      code,
      `${at}.member`,
      record.member,
      isName,
      "a role name",
    );
    for (const name of [role, member]) {
      if (!roles.has(name)) {
        throw new RoleDiffError(
          code,
          `${at} UNKNOWN_ROLE ${showName(name)} is not an allowlisted role`,
        );
      }
    }
    const key = keyOf(role, member);
    if (memberships.has(key)) {
      throw new RoleDiffError(
        code,
        `DUPLICATE_MEMBERSHIP ${showName(member)} in ${showName(role)}`,
      );
    }
    memberships.set(key, { role, member, ...label(at, record) });
  });

  let creatorAdminGrants: ProviderRoles["creatorAdminGrants"] = null;
  if (
    top.creator_admin_grants !== undefined &&
    top.creator_admin_grants !== null
  ) {
    const at = "creator_admin_grants";
    const record = checkKeys(
      code,
      at,
      top.creator_admin_grants,
      ["member", "source", "status"],
      ["applies_to", "evidence"],
    );
    const member = expectType(
      code,
      `${at}.member`,
      record.member,
      isName,
      "a role name",
    );
    if (!roles.has(member)) {
      throw new RoleDiffError(
        code,
        `${at} UNKNOWN_ROLE ${showName(member)} is not an allowlisted role`,
      );
    }
    creatorAdminGrants = { member, ...label(at, record) };
  }

  return {
    target,
    roles: [...roles.values()].sort((a, b) => compareText(a.name, b.name)),
    memberships: [...memberships.values()].sort(compareKeys),
    creatorAdminGrants,
  };
}

// ---------------------------------------------------------------------------
// Diff

const flag = (attribute: RoleAttribute, on: boolean) =>
  on ? attribute : `NO${attribute}`;

/** Compares a manifest with an observed snapshot. Pure and value-free. */
export function diffRoles(
  manifest: RoleManifest,
  snapshot: RoleSnapshot,
  providers: ProviderRoles,
): RoleDiff {
  const expectedRoles = new Map(
    manifest.roles.map((role) => [role.name, role]),
  );
  const observedRoles = new Map(
    snapshot.roles.map((role) => [role.name, role]),
  );
  const allowedRoles = new Map(
    providers.roles.map((role) => [role.name, role]),
  );
  for (const name of expectedRoles.keys()) {
    if (allowedRoles.has(name)) {
      throw new RoleDiffError(
        "PROVIDERS_INVALID",
        `ALLOWLIST_OVERLAP ${showName(name)} is in both the manifest and the allowlist`,
      );
    }
  }
  if (
    providers.creatorAdminGrants !== null &&
    expectedRoles.has(providers.creatorAdminGrants.member)
  ) {
    throw new RoleDiffError(
      "PROVIDERS_INVALID",
      "ALLOWLIST_OVERLAP creator_admin_grants.member is a manifest role",
    );
  }

  const missingRoles: string[] = [];
  const attributeDrift: AttributeDrift[] = [];
  const expiredValidUntil: string[] = [];
  for (const expected of manifest.roles) {
    const observed = observedRoles.get(expected.name);
    if (observed === undefined) {
      missingRoles.push(expected.name);
      continue;
    }
    for (const attribute of ROLE_ATTRIBUTES) {
      const want = expected.attributes[attribute];
      const got = observed.attributes[attribute];
      if (want !== got) {
        attributeDrift.push({
          role: expected.name,
          attribute,
          expected: flag(attribute, want),
          observed: flag(attribute, got),
        });
      }
    }
    if (expected.connectionLimit !== observed.connectionLimit) {
      attributeDrift.push({
        role: expected.name,
        attribute: "CONNECTION LIMIT",
        expected: String(expected.connectionLimit),
        observed: String(observed.connectionLimit),
      });
    }
    if (expected.validUntil !== (observed.validUntil !== "unset")) {
      if (
        !expected.validUntil &&
        observed.validUntil === "past" &&
        !expected.attributes.LOGIN &&
        !observed.attributes.LOGIN
      ) {
        // PostgreSQL cannot unset VALID UNTIL, so a closed break-glass
        // leaves a bound that has passed on a role that cannot log in.
        expiredValidUntil.push(expected.name);
      } else {
        attributeDrift.push({
          role: expected.name,
          attribute: "VALID UNTIL",
          expected: expected.validUntil ? "set" : "unset",
          observed: observed.validUntil,
        });
      }
    }
  }

  const extraRoles: string[] = [];
  const allowlistedRoles: AllowlistedRole[] = [];
  for (const observed of snapshot.roles) {
    if (expectedRoles.has(observed.name)) continue;
    const allowed = allowedRoles.get(observed.name);
    if (allowed === undefined) extraRoles.push(observed.name);
    else allowlistedRoles.push(allowed);
  }

  const expectedMemberships = new Map(
    manifest.memberships.map((row) => [keyOf(row.role, row.member), row]),
  );
  const observedMemberships = new Map(
    snapshot.memberships.map((row) => [keyOf(row.role, row.member), row]),
  );
  const allowedMemberships = new Map(
    providers.memberships.map((row) => [keyOf(row.role, row.member), row]),
  );
  const creator = providers.creatorAdminGrants?.member;

  const missingMemberships: MembershipKey[] = [];
  const membershipDrift: MembershipDrift[] = [];
  for (const expected of manifest.memberships) {
    const observed = observedMemberships.get(
      keyOf(expected.role, expected.member),
    );
    if (observed === undefined) {
      missingMemberships.push({ role: expected.role, member: expected.member });
      continue;
    }
    for (const [option, key] of [
      ["ADMIN", "admin"],
      ["INHERIT", "inherit"],
      ["SET", "set"],
    ] as const) {
      if (expected[key] !== observed[key]) {
        membershipDrift.push({
          role: expected.role,
          member: expected.member,
          option,
          expected: expected[key],
          observed: observed[key],
        });
      }
    }
  }

  const extraMemberships: MembershipKey[] = [];
  const allowlistedMemberships: AllowlistedMembership[] = [];
  const creatorAdminGrants: MembershipKey[] = [];
  for (const observed of snapshot.memberships) {
    const key = keyOf(observed.role, observed.member);
    if (expectedMemberships.has(key)) continue;
    const allowed = allowedMemberships.get(key);
    if (allowed !== undefined) {
      allowlistedMemberships.push(allowed);
    } else if (
      creator !== undefined &&
      observed.member === creator &&
      expectedRoles.has(observed.role) &&
      observed.admin &&
      !observed.inherit &&
      !observed.set
    ) {
      creatorAdminGrants.push({ role: observed.role, member: observed.member });
    } else {
      extraMemberships.push({ role: observed.role, member: observed.member });
    }
  }

  return {
    ok:
      missingRoles.length === 0 &&
      extraRoles.length === 0 &&
      attributeDrift.length === 0 &&
      missingMemberships.length === 0 &&
      extraMemberships.length === 0 &&
      membershipDrift.length === 0,
    target: providers.target,
    counts: {
      manifestRoles: manifest.roles.length,
      manifestMemberships: manifest.memberships.length,
      observedRoles: snapshot.roles.length,
      observedMemberships: snapshot.memberships.length,
      allowlistedRoles: allowlistedRoles.length,
      allowlistedMemberships: allowlistedMemberships.length,
      creatorAdminGrants: creatorAdminGrants.length,
    },
    missingRoles,
    extraRoles,
    attributeDrift,
    missingMemberships,
    extraMemberships,
    membershipDrift,
    expiredValidUntil,
    allowlistedRoles,
    allowlistedMemberships,
    creatorAdminGrants,
  };
}

/**
 * The text report: every finding by name, and the allowlisted entries still
 * labelled UNVERIFIED, so the G3 evidence shows what was accepted on trust.
 */
export function formatRoleDiff(diff: RoleDiff): string[] {
  const { counts } = diff;
  const lines = [
    `role-diff: ${diff.ok ? "PASS" : "FAIL"}`,
    `role-diff: manifest ${counts.manifestRoles} roles, ${counts.manifestMemberships} memberships; ` +
      `observed ${counts.observedRoles} roles (${counts.allowlistedRoles} allowlisted), ` +
      `${counts.observedMemberships} memberships (${counts.allowlistedMemberships} allowlisted, ` +
      `${counts.creatorAdminGrants} creator admin grants)`,
  ];
  const membership = (row: MembershipKey) =>
    `${showName(row.member)} in ${showName(row.role)}`;
  for (const name of diff.missingRoles)
    lines.push(`role-diff: missing role ${showName(name)}`);
  for (const name of diff.extraRoles)
    lines.push(`role-diff: extra role ${showName(name)}`);
  for (const drift of diff.attributeDrift) {
    lines.push(
      `role-diff: attribute drift ${showName(drift.role)} ${drift.attribute} (manifest ${drift.expected})`,
    );
  }
  for (const row of diff.missingMemberships)
    lines.push(`role-diff: missing membership ${membership(row)}`);
  for (const row of diff.extraMemberships)
    lines.push(`role-diff: extra membership ${membership(row)}`);
  for (const drift of diff.membershipDrift) {
    lines.push(
      `role-diff: membership drift ${membership(drift)} ${drift.option} (manifest ${drift.expected})`,
    );
  }
  for (const name of diff.expiredValidUntil) {
    lines.push(
      `role-diff: expired VALID UNTIL on NOLOGIN role ${showName(name)} (accepted)`,
    );
  }
  for (const role of diff.allowlistedRoles) {
    if (isUnverified(role.status)) {
      lines.push(
        `role-diff: allowlisted role ${showName(role.name)} (${role.source}, ${role.status})`,
      );
    }
  }
  for (const row of diff.allowlistedMemberships) {
    if (isUnverified(row.status)) {
      lines.push(
        `role-diff: allowlisted membership ${membership(row)} (${row.source}, ${row.status})`,
      );
    }
  }
  if (diff.creatorAdminGrants.length > 0) {
    lines.push(
      `role-diff: creator admin grants ${diff.creatorAdminGrants.length} to ${showName(diff.creatorAdminGrants[0]!.member)}`,
    );
  }
  return lines;
}
