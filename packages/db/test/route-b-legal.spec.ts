import { createHash } from "node:crypto";

import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  applyD1Draft,
  applySpikeUniques,
  spikeUniqueSql,
} from "../src/route-b/apply-draft.ts";
import { readDbBackend } from "../src/route-b/backend.ts";
import { isDuplicateKey, isDraftUniquenessError } from "../src/route-b/errors.ts";
import { createRouteBStores } from "../src/route-b/index.ts";
import type { LegalStore } from "../src/route-b/legal/types.ts";
import { DEFAULT_NAVIGATION } from "../src/route-b/legal/types.ts";
import type { SqlClient, SqlParam } from "../src/route-b/sql.ts";

function sha(markdown: string): string {
  return createHash("sha256").update(markdown, "utf8").digest("hex");
}

const NAV = {
  ...DEFAULT_NAVIGATION,
  label_en: "Privacy",
  label_th: "ความเป็นส่วนตัว",
  order: 20,
};

function draftInput(
  slug: string,
  version = "1.0",
  type: "general" | "privacy_notice" | "terms_of_service" = "general",
) {
  const markdown = "# Privacy Notice\n\nEnglish body\n\nประกาศ";
  return {
    slug,
    type,
    version,
    title: "Privacy Notice",
    markdown,
    content_sha256: sha(markdown),
    effective_at: new Date("2026-01-01T00:00:00.000Z"),
    navigation: NAV,
    actor_id: "admin-1",
  };
}

function pgliteSql(db: PGlite): SqlClient {
  const bind = (
    target: PGlite | { query: PGlite["query"] },
  ): SqlClient => ({
    query: async <Row extends Record<string, unknown>>(
      text: string,
      params?: readonly SqlParam[],
    ) => {
      const result = await target.query<Row>(
        text,
        params === undefined ? [] : [...params],
      );
      return { rows: result.rows };
    },
    transaction: (fn) =>
      "transaction" in target
        ? (target as PGlite).transaction((tx) => fn(bind(tx)))
        : fn(bind(target)),
  });
  return bind(db);
}

async function runLegalSuite(store: LegalStore, backend: string) {
  it(`${backend}: createDocument writes timestamps and a draft`, async () => {
    const created = await store.createDocument(draftInput(`privacy-${backend}`));
    expect(created.publication_status).toBe("draft");
    expect(created.revision).toBe(0);
    expect(created.createdAt).toBeInstanceOf(Date);
    expect(created.updatedAt).toBeInstanceOf(Date);
    expect(created.navigation.label_en).toBe("Privacy");
    const definition = await store.findDocument(`privacy-${backend}`);
    expect(definition?.archived_at).toBeNull();
    expect(definition?.createdAt).toBeInstanceOf(Date);
  });

  it(`${backend}: a second draft of the same slug is E11000 on the draft unique`, async () => {
    const slug = `draft-unique-${backend}`;
    await store.createDocument(draftInput(slug, "1.0"));
    await expect(
      store.createNextDraft(draftInput(slug, "1.1")),
    ).rejects.toSatisfy((error: unknown) => isDraftUniquenessError(error));
  });

  it(`${backend}: privacy_notice singleton collides per market`, async () => {
    await store.createDocument(
      draftInput(`pn-${backend}`, "1.0", "privacy_notice"),
    );
    await expect(
      store.createDocument(
        draftInput(`pn2-${backend}`, "1.0", "privacy_notice"),
      ),
    ).rejects.toSatisfy((error: unknown) => isDuplicateKey(error));
  });

  it(`${backend}: CAS updateDraft bumps revision and updatedAt`, async () => {
    const created = await store.createDocument(
      draftInput(`update-${backend}`, "2.0"),
    );
    const updated = await store.updateDraft({
      slug: created.slug,
      id: created._id,
      expectedRevision: 0,
      actor_id: "admin-2",
      patch: { title: "Privacy Notice 2" },
    });
    expect(updated?.revision).toBe(1);
    expect(updated?.title).toBe("Privacy Notice 2");
    expect(updated?.updatedAt.getTime()).toBeGreaterThanOrEqual(
      created.updatedAt.getTime(),
    );
    const stale = await store.updateDraft({
      slug: created.slug,
      id: created._id,
      expectedRevision: 0,
      actor_id: "admin-2",
      patch: { title: "stale" },
    });
    expect(stale).toBeNull();
  });

  it(`${backend}: publish, cancel scheduled, archive`, async () => {
    const created = await store.createDocument({
      ...draftInput(`lifecycle-${backend}`, "3.0"),
      effective_at: new Date(Date.now() + 86_400_000),
    });
    const published = await store.publishDraft({
      slug: created.slug,
      id: created._id,
      expectedRevision: 0,
      requestKey: `key-${backend}`,
      payloadHash: sha("payload"),
      actor_id: "admin-1",
      now: new Date(),
    });
    expect(published?.publication_status).toBe("scheduled");
    const cancelled = await store.cancelScheduled({
      slug: created.slug,
      version: created.version,
      expectedRevision: published!.revision,
      actor_id: "admin-1",
      reason: "hold",
      now: new Date(),
    });
    expect(cancelled?.publication_status).toBe("cancelled");
    const archived = await store.archiveDocument({
      slug: created.slug,
      expectedRevision: 0,
      actor_id: "admin-1",
      now: new Date(),
    });
    expect(archived?.archived_at).toBeInstanceOf(Date);
  });

  it(`${backend}: acceptTerms writes the user, an acceptance, and an append-only decision`, async () => {
    const userId = (backend === "mongo" ? "a" : "b").repeat(24);
    await store.insertUser(userId);
    await store.acceptTerms({
      userId,
      version: "3.1",
      contentSha256: "b".repeat(64),
      now: new Date(),
    });
    const user = await store.getUserTerms(userId);
    expect(user?.terms_version_accepted).toBe("3.1");
    expect(await store.countDecisions()).toBeGreaterThanOrEqual(1);
  });
}

describe("spike unique DDL", () => {
  it("promotes D1 [unique-not-live] indexes to CREATE UNIQUE INDEX", () => {
    const sql = spikeUniqueSql();
    expect(sql).toMatch(/uniq_editable_legal_draft_per_slug/);
    expect(sql).toMatch(/uniq_country_iso2/);
    expect(sql).toMatch(/uniq_user_terms_acceptance/);
  });
});

describe("readDbBackend", () => {
  it("defaults to mongo", () => {
    expect(readDbBackend({})).toBe("mongo");
    expect(readDbBackend({ DB_BACKEND: "mongo" })).toBe("mongo");
    expect(readDbBackend({ DB_BACKEND: "  " })).toBe("mongo");
  });

  it("accepts only the literal postgres", () => {
    expect(readDbBackend({ DB_BACKEND: "postgres" })).toBe("postgres");
    expect(() => readDbBackend({ DB_BACKEND: "POSTGRES" })).toThrow(
      /DB_BACKEND_INVALID/,
    );
  });
});

describe("legal store: mongo", () => {
  const stores = createRouteBStores("mongo");
  runLegalSuite(stores.legal, "mongo");
});

describe("legal store: postgres", () => {
  const db = new PGlite({ extensions: { pg_trgm } });
  let store: LegalStore;

  beforeAll(async () => {
    await applyD1Draft(db);
    await applySpikeUniques(db);
    store = createRouteBStores("postgres", pgliteSql(db)).legal;
  }, 120_000);

  afterAll(async () => {
    await db.close();
  });

  runLegalSuite(
    {
      createDocument: (input) => store.createDocument(input),
      createNextDraft: (input) => store.createNextDraft(input),
      updateDraft: (input) => store.updateDraft(input),
      publishDraft: (input) => store.publishDraft(input),
      cancelScheduled: (input) => store.cancelScheduled(input),
      archiveDocument: (input) => store.archiveDocument(input),
      acceptTerms: (input) => store.acceptTerms(input),
      findRevision: (id) => store.findRevision(id),
      findDocument: (slug) => store.findDocument(slug),
      insertUser: (id) => store.insertUser(id),
      getUserTerms: (id) => store.getUserTerms(id),
      countDecisions: () => store.countDecisions(),
    },
    "postgres",
  );

  it("postgres: missing market is not an explicit null", async () => {
    await store.createDocument(draftInput("presence-base"));
    const { rows } = await db.query<{ market: string | null; n: string[] }>(
      `SELECT market, _null_present AS n FROM content.legal_documents
       WHERE slug = 'presence-base'`,
    );
    expect(rows[0]?.market).toBeNull();
    expect(rows[0]?.n).not.toContain("market");
    expect(rows[0]?.n).toContain("archived_at");
  });

  it("postgres: terms_decisions are append-only", async () => {
    await expect(
      db.query(`UPDATE identity.terms_decisions SET version = 'x'`),
    ).rejects.toThrow(/append-only/);
  });
});
