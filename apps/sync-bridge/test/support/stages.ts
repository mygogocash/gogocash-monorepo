// The bridge's crash cut points (#3018 C2; plan §14.2-B "kill -9 at every
// stage"), and the wrappers that reach them through the seams main() already
// has. No fault-injection path ships in src/: the port stages wrap the Ports
// that Deps.connect returns, and the in-transaction stages wrap the SqlClient
// the real connectPorts is given, counting the statements of each apply
// transaction. A statement the applier adds later is a new index, so it is
// covered without a new stage name.
//
// A spec is `<stage>[:<n>]` (n >= 1, default 1):
//
// - a port stage, at its n-th occurrence in the process;
// - `tx-stmt-<k>`, after the k-th statement (0-based) of the process's n-th
//   apply transaction has returned;
// - `before-commit`, after the n-th apply transaction's last statement and
//   before its COMMIT;
// - `commit-ack-lost`, after the n-th apply transaction's COMMIT returned and
//   before the applier sees it.
//
// Everything recorded is value-free: stage names, ordinals, statement kinds
// read from the SQL text (never its parameters) and namespaces.

import { writeSync } from "node:fs";

import type { Ports } from "../../src/main.ts";
import { SqlError, type SqlClient, type SqlParam, type SqlQueryable } from "../../src/sql/client.ts";

/** Cut points between the bridge's ports, in the order a run reaches them. */
export const PORT_STAGES = [
  /** run: the pre-open check passed and no stream is open yet. */
  "after-preopen",
  /** run: a stream batch arrived, before the grouper saw it. */
  "after-batch",
  /** run: the grouper closed a group, before it is applied. */
  "after-group-closed",
  /** run: the applier's transaction committed and apply() returned, before the beat. */
  "after-apply",
  /** run: the dead-man beat after a commit or an idle batch. */
  "after-beat",
  /** run: the store was marked HALTED, before the halt page. */
  "after-halt-mark",
  /** clear-halt: the rolled-back probe returned, before the clear. */
  "after-probe",
  /** clear-halt: the compare-and-set clear landed, before the page and the ledger draft. */
  "after-clear",
] as const;

/** Cut points around an apply transaction's COMMIT. */
export const COMMIT_STAGES = ["before-commit", "commit-ack-lost"] as const;

export type PortStage = (typeof PORT_STAGES)[number];

const TX_STATEMENT = /^tx-stmt-(0|[1-9][0-9]{0,3})$/;
const SPEC = /^([a-z0-9-]+)(?::([1-9][0-9]{0,5}))?$/;

export interface StageSpec {
  readonly stage: string;
  readonly n: number;
}

/** Whether `stage` names a cut point: a port stage, a commit stage or tx-stmt-<k>. */
export function isStage(stage: string): boolean {
  return (
    (PORT_STAGES as readonly string[]).includes(stage) ||
    (COMMIT_STAGES as readonly string[]).includes(stage) ||
    TX_STATEMENT.test(stage)
  );
}

export function parseStageSpec(text: string): StageSpec {
  const match = SPEC.exec(text);
  if (match === null || !isStage(match[1]!)) throw new Error(`not a stage spec: ${text}`);
  return { stage: match[1]!, n: match[2] === undefined ? 1 : Number(match[2]) };
}

/** Faults are injected inside apply transactions only. */
function faultable(kind: FaultKind, stage: string): boolean {
  if (kind === "error") return TX_STATEMENT.test(stage);
  if (kind === "ack-lost") return stage === "commit-ack-lost";
  return TX_STATEMENT.test(stage) || stage === "before-commit";
}

/** `<kind>@<stage>[:<n>]`, for example terminate@tx-stmt-3:2. */
export function parseFaultSpec(text: string): NonNullable<CutsOptions["fault"]> {
  const at = text.indexOf("@");
  const kind = text.slice(0, at);
  if (at <= 0 || (kind !== "error" && kind !== "ack-lost" && kind !== "terminate")) {
    throw new Error(`not a fault spec: ${text}`);
  }
  const spec = parseStageSpec(text.slice(at + 1));
  if (!faultable(kind, spec.stage)) throw new Error(`a ${kind} fault cannot be injected at ${spec.stage}`);
  return { kind, at: spec };
}

/**
 * A statement's kind, from its SQL text only: the verb and the first
 * schema-qualified table it names, or the two reads the applier opens with.
 */
export function statementKind(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (/^SELECT pg_current_wal_insert_lsn\(\)/.test(flat)) return "lsn";
  if (/\bFROM sync\.checkpoint c\b.*\bFOR UPDATE OF c$/.test(flat)) return "place";
  const verb = /^([A-Z]+)/.exec(flat)?.[1] ?? "?";
  const table = /\b(?:INTO|UPDATE|FROM)\s+("?[A-Za-z_]+"?\."?[A-Za-z_]+"?)/.exec(flat)?.[1]?.replaceAll('"', "") ?? "?";
  return `${verb} ${table}`;
}

/** How a fault is injected at its stage instead of, or after, the real step. */
export type FaultKind =
  /** The statement fails before it runs, as a dropped connection does (tx-stmt-<k> only). */
  | "error"
  /** The COMMIT landed, then the call fails as a dropped connection does (commit-ack-lost only). */
  | "ack-lost"
  /** The transaction's own backend is terminated (pg only; tx-stmt-<k> or before-commit). */
  | "terminate";

export interface CutsOptions {
  /** SIGKILL the process at this cut. */
  readonly kill?: StageSpec;
  /**
   * SIGSTOP the process at this cut, once, after writing PAUSED_LINE to
   * stderr: the parent acts on the stopped process (an engine outage), then
   * sends SIGCONT and the process goes on from the cut.
   */
  readonly pause?: StageSpec;
  readonly fault?: { readonly kind: FaultKind; readonly at: StageSpec };
  /** Receives one value-free line per cut reached. */
  readonly trace?: (line: string) => void;
}

/** Exit code: the armed kill was never reached. */
export const KILL_MISSED = 13;

/** The stderr line a process writes when it stops itself at its pause cut. */
export const PAUSED_LINE = (spec: StageSpec) => `stage-child: paused at ${spec.stage}:${spec.n}`;

/**
 * Counts the cuts a process reaches, records them, and kills the process at
 * the armed one. The kill is a SIGKILL to the process itself; the thread then
 * blocks, so no later JavaScript (no COMMIT, no store write) can run first.
 */
export class Cuts {
  readonly #kill: StageSpec | null;
  readonly #pause: StageSpec | null;
  readonly #fault: NonNullable<CutsOptions["fault"]> | null;
  readonly #trace: ((line: string) => void) | null;
  readonly #seen = new Map<string, number>();
  #killed = false;
  #paused = false;

  constructor(options: CutsOptions = {}) {
    this.#kill = options.kill ?? null;
    this.#pause = options.pause ?? null;
    this.#fault = options.fault ?? null;
    this.#trace = options.trace ?? null;
  }

  /** True while a kill is armed and has not happened. */
  get killArmed(): boolean {
    return this.#kill !== null && !this.#killed;
  }

  /** A port stage was reached. */
  port(stage: PortStage, detail = ""): void {
    const n = (this.#seen.get(stage) ?? 0) + 1;
    this.#seen.set(stage, n);
    this.#reached(stage, n, detail);
  }

  /** An in-transaction or commit stage of apply transaction `n` was reached. */
  tx(stage: string, n: number, detail = ""): void {
    this.#reached(stage, n, detail);
  }

  /** The fault armed for (stage, apply transaction n), if any. */
  faultAt(stage: string, n: number): FaultKind | null {
    const fault = this.#fault;
    return fault !== null && fault.at.stage === stage && fault.at.n === n ? fault.kind : null;
  }

  /**
   * Called before apply transaction `n` commits: a tx-stmt kill armed for this
   * transaction whose statement never came can no longer happen, so the
   * process exits before COMMIT and the transaction rolls back.
   */
  beforeCommit(n: number): void {
    const kill = this.#kill;
    if (kill !== null && !this.#killed && TX_STATEMENT.test(kill.stage) && kill.n === n) {
      this.#trace?.(`kill-missed ${kill.stage}:${kill.n}`);
      process.exit(KILL_MISSED);
    }
  }

  #reached(stage: string, n: number, detail: string): void {
    this.#trace?.(`${stage} ${n}${detail === "" ? "" : ` ${detail}`}`);
    const pause = this.#pause;
    if (pause !== null && !this.#paused && pause.stage === stage && pause.n === n) {
      this.#paused = true;
      // Synchronous, so the line is in the pipe before the stop: a parent
      // that reads it finds the process stopped, or about to be.
      writeSync(2, `${PAUSED_LINE(pause)}\n`);
      // SIGSTOP stops every thread of the process before kill(2) returns;
      // after SIGCONT this cut returns and the process goes on.
      process.kill(process.pid, "SIGSTOP");
    }
    const kill = this.#kill;
    if (kill !== null && !this.#killed && kill.stage === stage && kill.n === n) {
      this.#killed = true;
      process.kill(process.pid, "SIGKILL");
      // SIGKILL to the process itself lands before kill(2) returns on Linux
      // and macOS; block anyway, so nothing can run if it is late.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000);
    }
  }
}

/**
 * The statement-indexed SqlClient: each transaction it runs while `armed()`
 * is an apply transaction, numbered from 1, and every statement in it is a
 * cut after it returns. Other transactions and plain queries pass through.
 */
export function stagedSql<T extends SqlClient>(inner: T, cuts: Cuts, armed: () => boolean): T {
  let ordinal = 0;
  return {
    ...inner,
    query: (text: string, params?: readonly SqlParam[]) => inner.query(text, params),
    async transaction<R>(fn: (tx: SqlQueryable) => Promise<R>): Promise<R> {
      if (!armed()) return inner.transaction(fn);
      ordinal += 1;
      const n = ordinal;
      let statements = 0;
      const result = await inner.transaction(async (tx) => {
        const staged: SqlQueryable = {
          async query<Row extends Record<string, unknown>>(text: string, params?: readonly SqlParam[]) {
            const k = statements;
            statements += 1;
            const stage = `tx-stmt-${k}`;
            const fault = cuts.faultAt(stage, n);
            if (fault === "error") throw new SqlError(null);
            if (fault === "terminate") await tx.query("SELECT pg_terminate_backend(pg_backend_pid())");
            const rows = await tx.query<Row>(text, params);
            cuts.tx(stage, n, statementKind(text));
            return rows;
          },
        };
        const value = await fn(staged);
        if (cuts.faultAt("before-commit", n) === "terminate") {
          await tx.query("SELECT pg_terminate_backend(pg_backend_pid())");
        }
        cuts.beforeCommit(n);
        cuts.tx("before-commit", n, `statements=${statements}`);
        return value;
      });
      cuts.tx("commit-ack-lost", n);
      if (cuts.faultAt("commit-ack-lost", n) === "ack-lost") throw new SqlError(null);
      return result;
    },
  };
}

/**
 * Wraps each port so its stage is reached right after the port's own step:
 * the pre-open check passed, a batch arrived, a group closed, an apply
 * returned, the store was marked HALTED, the probe returned, the clear landed.
 * The beat's stage is reached by the heartbeat the caller passes to main().
 */
export function stagedPorts<Batch, Group>(ports: Ports<Batch, Group>, cuts: Cuts): Ports<Batch, Group> {
  return {
    ...ports,
    store: {
      ...ports.store,
      markHalted: async (code, kind) => {
        await ports.store.markHalted(code, kind);
        cuts.port("after-halt-mark");
      },
      clearHalt: async (clear) => {
        await ports.store.clearHalt(clear);
        cuts.port("after-clear");
      },
    },
    preOpen: async (start, options) => {
      const verdict = await ports.preOpen(start, options);
      if (verdict.ok) cuts.port("after-preopen");
      return verdict;
    },
    stream: (start) =>
      (async function* () {
        for await (const batch of ports.stream(start)) {
          cuts.port("after-batch");
          yield batch;
        }
      })(),
    grouper: (t0) => {
      const grouper = ports.grouper(t0);
      return {
        push(batch) {
          const closed = grouper.push(batch);
          for (let k = 0; k < closed.length; k += 1) cuts.port("after-group-closed");
          return closed;
        },
        get open() {
          return grouper.open;
        },
      };
    },
    applier: {
      apply: async (group) => {
        const outcome = await ports.applier.apply(group);
        cuts.port("after-apply");
        return outcome;
      },
      resumeFrom: (token, epoch) => ports.applier.resumeFrom(token, epoch),
    },
    probe: async (start, t0) => {
      const result = await ports.probe(start, t0);
      cuts.port("after-probe");
      return result;
    },
  };
}
