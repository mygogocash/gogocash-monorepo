import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "node:util";

import { planetScalePitrProvider, secretText, type PitrBranchApi, type SecretText } from "../src/point/planetscale.ts";
import { ComparePointError, withComparePoint } from "../src/point/provider.ts";
import type { ComparePoint } from "../src/point/select.ts";
import { SqlError, type PgConnection, type SqlRows } from "../src/sql/session.ts";

const POINT: ComparePoint = {
  t0Key: (100n << 32n) | 5n,
  expectedSeq: 42n,
  nextSeq: 43n,
  nextLsnBefore: "0/3000",
  notBeforeUs: 1_791_244_810_000_000n,
  beforeUs: 1_791_244_820_000_000n,
  targetUs: 1_791_244_819_999_000n,
};
const BRANCH = `compare-42-${POINT.targetUs}`;
const BRANCH_ID = "br-fake-1";

type Step = "createBranchAt" | "waitReady" | "setRolePassword" | "connect" | "deleteBranch" | "end";

interface FakeApi extends PitrBranchApi {
  readonly calls: string[];
  readonly passwords: string[];
  readonly created: { name: string; pointInTimeUs: bigint }[];
}

/**
 * A fake PITR API. Every failure it throws quotes the password it was given,
 * the worst case of an API client that echoes its request, so the tests
 * prove the provider never lets such an error out.
 */
function fakeApi(options: { failAt?: Step; restoredSeq?: bigint | null } = {}): FakeApi {
  const calls: string[] = [];
  const passwords: string[] = [];
  const created: { name: string; pointInTimeUs: bigint }[] = [];
  const leakyError = (step: Step) =>
    new Error(`${step} rejected: password=${passwords.at(-1) ?? "none"} branch=${BRANCH_ID}`);
  const maybeFail = (step: Step) => {
    if (options.failAt === step) throw leakyError(step);
  };
  const restoredSeq = options.restoredSeq === undefined ? POINT.expectedSeq : options.restoredSeq;
  return {
    calls,
    passwords,
    created,
    async createBranchAt(input) {
      calls.push(`createBranchAt ${input.name}`);
      created.push(input);
      maybeFail("createBranchAt");
      return { branchId: BRANCH_ID };
    },
    async waitReady(branchId) {
      calls.push(`waitReady ${branchId}`);
      maybeFail("waitReady");
    },
    async setRolePassword(input) {
      calls.push(`setRolePassword ${input.branchId} ${input.role}`);
      passwords.push(input.password.reveal());
      maybeFail("setRolePassword");
      return { password: input.password };
    },
    async connect(input) {
      calls.push(`connect ${input.branchId} ${input.role}`);
      assert.equal(input.password.reveal(), passwords.at(-1), "connect uses the password just set");
      maybeFail("connect");
      const session: PgConnection = {
        async query<Row extends Record<string, unknown>>(text: string): Promise<SqlRows<Row>> {
          calls.push(`query ${text.includes("max(seq)") ? "max(seq)" : "other"}`);
          const rows = (text.includes("max(seq)") ? [{ seq: restoredSeq }] : []) as unknown as Row[];
          return { rows, rowCount: rows.length };
        },
        async end() {
          calls.push("end");
          if (options.failAt === "end") throw new SqlError("08006");
        },
      };
      return session;
    },
    async deleteBranch(branchId) {
      calls.push(`deleteBranch ${branchId}`);
      maybeFail("deleteBranch");
    },
  };
}

const FIXED = Uint8Array.from({ length: 32 }, (_, n) => (n * 37 + 11) & 0xff);
const fixedBytes = (n: number) => {
  assert.equal(n, 32);
  return FIXED.slice();
};

/** Every rendering of a value an error report or a log line could use. */
function renderings(value: unknown): string[] {
  const out = [String(value), inspect(value, { depth: 10, showHidden: true }), inspect(value, { depth: 10 })];
  try {
    out.push(JSON.stringify(value) ?? "");
  } catch {
    // A cycle; the other renderings still cover it.
  }
  if (value instanceof Error) {
    out.push(value.message, value.stack ?? "");
    let cause: unknown = value.cause;
    while (cause !== undefined) {
      out.push(...renderings(cause));
      cause = cause instanceof Error ? cause.cause : undefined;
    }
  }
  return out;
}

function assertNoSecret(value: unknown, secret: string): void {
  assert.ok(secret.length >= 40, "the secret under test is a real generated password");
  for (const text of renderings(value)) assert.ok(!text.includes(secret), "a rendering contains the password");
}

test("the branch is restored at exactly targetUs under a deterministic name", async () => {
  const api = fakeApi();
  const provider = planetScalePitrProvider(api, { randomBytes: fixedBytes });
  assert.equal(provider.kind, "planetscale-pitr");
  const opened = await provider.open(POINT);
  assert.deepEqual(api.created, [{ name: BRANCH, pointInTimeUs: POINT.targetUs }]);
  assert.equal(opened.label, `planetscale-pitr:${BRANCH}`);
  assert.deepEqual(api.calls, [
    `createBranchAt ${BRANCH}`,
    `waitReady ${BRANCH_ID}`,
    `setRolePassword ${BRANCH_ID} verify_ro`,
    `connect ${BRANCH_ID} verify_ro`,
  ]);
  await opened.close();
  assert.deepEqual(api.calls.slice(4), ["end", `deleteBranch ${BRANCH_ID}`]);
});

test("the role and branch prefix can be set", async () => {
  const api = fakeApi();
  const opened = await planetScalePitrProvider(api, { role: "compare_ro", branchPrefix: "nightly" }).open(POINT);
  assert.equal(api.created[0]!.name, `nightly-42-${POINT.targetUs}`);
  assert.ok(api.calls.includes(`setRolePassword ${BRANCH_ID} compare_ro`));
  await opened.close();
});

test("the password is 32 random bytes, base64url, fresh per open", async () => {
  const api = fakeApi();
  let asked = 0;
  const opened = await planetScalePitrProvider(api, {
    randomBytes: (n) => {
      asked += 1;
      return fixedBytes(n);
    },
  }).open(POINT);
  await opened.close();
  assert.equal(asked, 1);
  assert.deepEqual(new Uint8Array(Buffer.from(api.passwords[0]!, "base64url")), FIXED);
  assert.match(api.passwords[0]!, /^[A-Za-z0-9_-]{43}$/);

  // The default generator: 32 bytes each time, never the same twice.
  const real = fakeApi();
  const provider = planetScalePitrProvider(real);
  for (let n = 0; n < 2; n += 1) await (await provider.open(POINT)).close();
  assert.equal(real.passwords.length, 2);
  for (const password of real.passwords) assert.equal(Buffer.from(password, "base64url").length, 32);
  assert.notEqual(real.passwords[0], real.passwords[1]);
});

for (const step of ["waitReady", "setRolePassword", "connect"] as const) {
  test(`a failure at ${step} deletes the branch and throws OPEN_FAILED without the password`, async () => {
    const api = fakeApi({ failAt: step });
    const provider = planetScalePitrProvider(api);
    let caught: unknown;
    await assert.rejects(provider.open(POINT), (error) => {
      caught = error;
      assert.ok(error instanceof ComparePointError);
      assert.equal(error.code, "OPEN_FAILED");
      assert.equal(error.message, `OPEN_FAILED branch=${BRANCH}`);
      return true;
    });
    assert.equal(api.calls.at(-1), `deleteBranch ${BRANCH_ID}`);
    assert.equal(api.calls.filter((call) => call.startsWith("deleteBranch")).length, 1);
    if (api.passwords.length > 0) assertNoSecret(caught, api.passwords[0]!);
  });
}

test("a failed createBranchAt is OPEN_FAILED and deletes nothing it does not know", async () => {
  const api = fakeApi({ failAt: "createBranchAt" });
  await assert.rejects(
    planetScalePitrProvider(api).open(POINT),
    (error) => error instanceof ComparePointError && error.code === "OPEN_FAILED",
  );
  assert.deepEqual(api.calls, [`createBranchAt ${BRANCH}`]);
});

test("a seq-guard failure through withComparePoint deletes the branch", async () => {
  const api = fakeApi({ restoredSeq: 41n });
  let ran = false;
  await assert.rejects(
    withComparePoint(planetScalePitrProvider(api), POINT, async () => {
      ran = true;
    }),
    (error) => error instanceof ComparePointError && error.code === "SEQ_MISMATCH",
  );
  assert.equal(ran, false);
  assert.deepEqual(api.calls.slice(-3), ["query max(seq)", "end", `deleteBranch ${BRANCH_ID}`]);
});

test("an fn failure through withComparePoint deletes the branch", async () => {
  const api = fakeApi();
  const boom = new Error("fn failed");
  await assert.rejects(
    withComparePoint(planetScalePitrProvider(api), POINT, async () => {
      throw boom;
    }),
    (error) => error === boom,
  );
  assert.deepEqual(api.calls.slice(-2), ["end", `deleteBranch ${BRANCH_ID}`]);
});

test("a normal run through withComparePoint deletes the branch after fn", async () => {
  const api = fakeApi();
  const result = await withComparePoint(planetScalePitrProvider(api), POINT, async (session) => {
    await session.query("SELECT 1");
    return "compared";
  });
  assert.equal(result, "compared");
  assert.deepEqual(api.calls.slice(-4), ["query max(seq)", "query other", "end", `deleteBranch ${BRANCH_ID}`]);
});

test("close always attempts the delete, even when ending the session fails", async () => {
  const api = fakeApi({ failAt: "end" });
  const opened = await planetScalePitrProvider(api).open(POINT);
  await assert.rejects(
    opened.close(),
    (error) => error instanceof ComparePointError && error.code === "CLOSE_FAILED",
  );
  assert.deepEqual(api.calls.slice(-2), ["end", `deleteBranch ${BRANCH_ID}`]);
});

test("a failed delete is BRANCH_DELETE_FAILED naming the branch only", async () => {
  const api = fakeApi({ failAt: "deleteBranch" });
  const opened = await planetScalePitrProvider(api).open(POINT);
  let caught: unknown;
  await assert.rejects(opened.close(), (error) => {
    caught = error;
    assert.ok(error instanceof ComparePointError);
    assert.equal(error.code, "BRANCH_DELETE_FAILED");
    assert.equal(error.message, `BRANCH_DELETE_FAILED branch=${BRANCH}`);
    return true;
  });
  assertNoSecret(caught, api.passwords[0]!);
  // close is idempotent: a second call reports the same outcome, no new delete.
  await assert.rejects(opened.close(), (error) => error === caught);
  assert.equal(api.calls.filter((call) => call.startsWith("deleteBranch")).length, 1);
});

test("an open failure whose cleanup delete also fails still says OPEN_FAILED and names the orphan", async () => {
  // waitReady fails, then the cleanup delete fails as well.
  const api = fakeApi({ failAt: "waitReady" });
  api.deleteBranch = async (branchId) => {
    api.calls.push(`deleteBranch ${branchId}`);
    throw new Error("delete rejected");
  };
  await assert.rejects(planetScalePitrProvider(api).open(POINT), (error) => {
    assert.ok(error instanceof ComparePointError);
    assert.equal(error.code, "OPEN_FAILED");
    assert.ok(error.cause instanceof ComparePointError);
    assert.equal(error.cause.code, "BRANCH_DELETE_FAILED");
    assert.equal(error.cause.message, `BRANCH_DELETE_FAILED branch=${BRANCH}`);
    return true;
  });
});

test("the password never appears in errors, the provider, the opened point or its label", async () => {
  const api = fakeApi({ failAt: "deleteBranch" });
  const provider = planetScalePitrProvider(api);
  const opened = await provider.open(POINT);
  const password = api.passwords[0]!;
  assertNoSecret(provider, password);
  assertNoSecret(opened, password);
  assertNoSecret(opened.label, password);
  let closeError: unknown;
  await opened.close().catch((error: unknown) => {
    closeError = error;
  });
  assertNoSecret(closeError, password);

  for (const step of ["setRolePassword", "connect"] as const) {
    const failing = fakeApi({ failAt: step });
    let caught: unknown;
    await planetScalePitrProvider(failing)
      .open(POINT)
      .catch((error: unknown) => {
        caught = error;
      });
    assert.ok(caught instanceof ComparePointError);
    assertNoSecret(caught, failing.passwords[0]!);
  }
});

test("secretText hides its value from every rendering but reveal()", () => {
  const value = "s3cr3t-value-that-is-long-enough-to-search-for";
  const secret: SecretText = secretText(value);
  assert.equal(secret.reveal(), value);
  assert.equal(String(secret), "[redacted]");
  assert.equal(`${secret}`, "[redacted]");
  assert.equal(JSON.stringify(secret), '"[redacted]"');
  assert.equal(JSON.stringify({ password: secret }), '{"password":"[redacted]"}');
  assert.equal(inspect(secret), "[redacted]");
  assert.equal(inspect({ password: secret }, { showHidden: true }).includes(value), false);
  assert.deepEqual(Object.keys(secret), []);
  for (const key of Reflect.ownKeys(secret)) {
    const descriptor = Object.getOwnPropertyDescriptor(secret, key)!;
    assert.equal(descriptor.enumerable, false);
    assert.notEqual(descriptor.value, value, "the value is never a property");
  }
});
