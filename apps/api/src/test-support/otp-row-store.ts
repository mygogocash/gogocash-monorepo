import { mongoFilterMatches } from './mongo-filter-match';

type Row = Record<string, unknown>;

/**
 * #5722 (#5765 review L3): a code collection held in memory, for specs that
 * race two code requests for one contact. It answers the upsert
 * (`findOneAndUpdate`) and the `deleteOne` the code sites send, each through
 * `.exec()`, and reads every filter with `mongoFilterMatches`, so the filter
 * a site sends decides which row it replaces or deletes, as in Mongo: a
 * delete that matches the contact alone removes a newer request's code.
 *
 * An upsert that finds no row starts one from the filter's fields, so give
 * it equality fields only, as the code sites do.
 */
export function otpRowStore() {
  const rows: Row[] = [];
  /** The `$set` of each write, in order: what each request stored. */
  const writes: Row[] = [];
  return {
    rows,
    writes,
    findOneAndUpdate(
      filter: Row,
      update: { $set?: Row },
      options?: { upsert?: boolean },
    ) {
      return {
        exec: async () => {
          const set = update.$set ?? {};
          writes.push({ ...set });
          let row = rows.find((each) => mongoFilterMatches(each, filter));
          if (!row && options?.upsert) {
            row = { ...filter };
            rows.push(row);
          }
          if (row) Object.assign(row, set);
          return row ?? null;
        },
      };
    },
    deleteOne(filter: Row) {
      return {
        exec: async () => {
          const index = rows.findIndex((each) =>
            mongoFilterMatches(each, filter),
          );
          if (index === -1) return { deletedCount: 0 };
          rows.splice(index, 1);
          return { deletedCount: 1 };
        },
      };
    },
  };
}

/** How long `heldSends().waitFor` waits in real time before it gives up. */
const HELD_SEND_WAIT_MS = 10_000;

/**
 * Code email sends that the test settles by hand, so two requests can be held
 * mid-send and finished in the order a race needs. Each `hold(code)` is one
 * send: it records the code the email carried and stays pending until the
 * test calls `deliver()` or `fail(error)` on it.
 */
export function heldSends() {
  const held: Array<{
    code: string;
    deliver: () => void;
    fail: (error: unknown) => void;
  }> = [];
  return {
    held,
    hold(code: string): Promise<void> {
      return new Promise<void>((resolve, reject) => {
        held.push({ code, deliver: () => resolve(), fail: reject });
      });
    },
    /**
     * Wait until `count` sends are held. Real time passes in between, since
     * each request hashes its code with bcrypt on libuv's thread pool first.
     */
    async waitFor(count: number): Promise<void> {
      const startedAt = Date.now();
      while (held.length < count) {
        if (Date.now() - startedAt > HELD_SEND_WAIT_MS) {
          throw new Error(
            `Only ${held.length} of ${count} code emails were sent.`,
          );
        }
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    },
  };
}
