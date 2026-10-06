// K2 (#3017): the local compare-point provider. It reads Postgres under a
// snapshot exported by another session on the same server
// (pg_export_snapshot, then SET TRANSACTION SNAPSHOT), which stands in for a
// point-in-time restore in tests and local runs. It ignores the point's
// targetUs: the snapshot fixes the data, and the seq guard in
// withComparePoint aborts when the snapshot is not at the expected group.
//
// The exporting transaction must stay open, on its own session, until every
// importer has started: once it ends, the snapshot cannot be imported.

import type { PgConnection } from "../sql/session.ts";
import { ComparePointError, type ComparePointProvider, type OpenedPoint } from "./provider.ts";

/**
 * A snapshot id as pg_export_snapshot returns it on PostgreSQL 18: two
 * upper-case hex words and a decimal counter, for example
 * `00000003-0000001B-1`.
 */
export const SNAPSHOT_ID = /^[0-9A-F]{8}-[0-9A-F]{8}-[0-9]+$/;

/**
 * Starts a REPEATABLE READ transaction on `holder` and exports its snapshot.
 * The snapshot stays importable until release(), an idempotent COMMIT. The
 * holder session itself is the caller's to end.
 */
export async function exportSnapshot(
  holder: PgConnection,
): Promise<{ readonly snapshotId: string; release(): Promise<void> }> {
  await holder.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  let snapshotId: unknown;
  try {
    const { rows } = await holder.query<{ id: unknown }>("SELECT pg_export_snapshot() AS id");
    snapshotId = rows[0]?.id;
    if (typeof snapshotId !== "string" || !SNAPSHOT_ID.test(snapshotId)) {
      throw new ComparePointError("SNAPSHOT_ID_INVALID");
    }
  } catch (error) {
    await holder.query("ROLLBACK").catch(() => {});
    throw error;
  }
  const id = snapshotId;
  let released: Promise<void> | null = null;
  return {
    snapshotId: id,
    release() {
      released ??= holder.query("COMMIT").then(() => undefined);
      return released;
    },
  };
}

/**
 * A provider whose sessions import `snapshotId`. The id is validated here,
 * before any connection, because SET TRANSACTION SNAPSHOT takes no bind
 * parameter and the id is interpolated into the statement.
 */
export function localSnapshotProvider(options: {
  readonly connect: () => Promise<PgConnection>;
  readonly snapshotId: string;
}): ComparePointProvider {
  const { connect, snapshotId } = options;
  if (typeof snapshotId !== "string" || !SNAPSHOT_ID.test(snapshotId)) {
    throw new ComparePointError("SNAPSHOT_ID_INVALID");
  }
  // Only reached for an id that matched SNAPSHOT_ID: hex, digits and hyphens.
  const setSnapshot = `SET TRANSACTION SNAPSHOT '${snapshotId}'`;

  return {
    kind: "local-snapshot",
    async open(): Promise<OpenedPoint> {
      let session: PgConnection;
      try {
        session = await connect();
      } catch (error) {
        throw new ComparePointError("OPEN_FAILED", undefined, { cause: error });
      }
      try {
        await session.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        await session.query(setSnapshot);
      } catch (error) {
        await session.query("ROLLBACK").catch(() => {});
        await session.end().catch(() => {});
        throw new ComparePointError("OPEN_FAILED", undefined, { cause: error });
      }

      let closing: Promise<void> | null = null;
      const close = async (): Promise<void> => {
        let failure: unknown = null;
        try {
          await session.query("ROLLBACK");
        } catch (error) {
          failure = error;
        }
        try {
          await session.end();
        } catch (error) {
          failure ??= error;
        }
        if (failure !== null) throw new ComparePointError("CLOSE_FAILED", undefined, { cause: failure });
      };
      return {
        session: { query: (text, params) => session.query(text, params) },
        label: `local-snapshot:${snapshotId}`,
        close() {
          closing ??= close();
          return closing;
        },
      };
    },
  };
}
