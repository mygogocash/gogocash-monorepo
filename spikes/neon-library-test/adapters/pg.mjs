/** `pg` on its own: the driver the other two candidates sit on. */
const BEGIN = {
  "read committed": "BEGIN ISOLATION LEVEL READ COMMITTED",
  "repeatable read": "BEGIN ISOLATION LEVEL REPEATABLE READ",
  serializable: "BEGIN ISOLATION LEVEL SERIALIZABLE",
};

export function create(pool) {
  return {
    name: "pg",
    async run(text, params = []) {
      return (await pool.query(text, params)).rows;
    },
    async named(name, text, params = []) {
      return (await pool.query({ name, text, values: params })).rows;
    },
    // With the bare driver the transaction is hand-written: one client, BEGIN
    // at the level, COMMIT, and ROLLBACK on any failure.
    async tx(level, work) {
      const client = await pool.connect();
      let result;
      try {
        await client.query(BEGIN[level]);
        result = await work({
          run: async (text, params = []) =>
            (await client.query(text, params)).rows,
        });
        await client.query("COMMIT");
      } catch (error) {
        // A client whose ROLLBACK failed is not safe to reuse: destroy it.
        let broken = false;
        await client.query("ROLLBACK").catch(() => {
          broken = true;
        });
        client.release(broken);
        throw error;
      }
      client.release();
      return result;
    },
    errorCode: (error) => error?.code,
    codePath: (error) => (error?.code ? "error.code" : "none"),
  };
}
