// Scan 7, references and the user-key map (#3029, plan §3): every source that
// keys data to a user (ObjectId or string user_id, assigned_user_id,
// converted_user_id, referred_by, referrer_id, the actor_key HMAC,
// support-thread membership and mycashback_linked_ids), its forms, and the
// orphans among them, each orphan a ticket of HMAC ids and counts. Every
// expected count below is derived by hand from the documents it runs on.
import assert from "node:assert/strict";
import test from "node:test";

import {
  arr,
  doc,
  nul,
  objectId,
  str,
  sub,
} from "../../../packages/data-model/test/fixtures/raw-bson-writer.ts";

import { SCANS, censusFromArchive } from "../census.mjs";
import { createCensus } from "../lib/engine.mjs";
import { hmacIdsFor } from "../lib/hmac-ids.mjs";
import { referencesScan } from "../lib/references.mjs";
import { renderReport } from "../lib/reporter.mjs";
import { pointerOf } from "../lib/walker.mjs";
import { CANARIES, FIXTURE_DB, fixtureArchive } from "./fixtures/synthetic-archive-writer.mjs";

const RUN_KEY = new Uint8Array(32).fill(19);
const hmac = hmacIdsFor(RUN_KEY);

/** The fixture's synthetic ObjectId layout: 0x65 0x10, eight zero bytes, then n as two bytes. */
const oid = (n) => Uint8Array.from([0x65, 0x10, 0, 0, 0, 0, 0, 0, 0, 0, (n >> 8) & 0xff, n & 0xff]);
const oidHex = (n) => Buffer.from(oid(n)).toString("hex");
/** The per-run HMAC id of the document (or missing target) whose `_id` is oid(n). */
const idOf = (n) => hmac(`objectId:${oidHex(n)}`);
const id = (n) => objectId("_id", oid(n));

async function* once(bytes) {
  yield bytes;
}

const result = await censusFromArchive(once(fixtureArchive()), {
  runKey: RUN_KEY,
  expectedDatabases: [FIXTURE_DB],
  scans: SCANS,
});

function sourceOf(record, ns, pointer, relation) {
  const found = record.sections.references.user_key_map.filter(
    (s) => s.ns === ns && pointerOf(s.path) === pointer && s.relation === relation,
  );
  assert.equal(found.length, 1, `user-key map entries for ${ns} ${pointer} ${relation}`);
  return found[0];
}

/** A census of hand-built namespaces (each `[ns, docs]`), through the engine. */
function censusOf(namespaces) {
  const census = createCensus({
    runKey: RUN_KEY,
    scans: [referencesScan],
    options: { expectedDatabases: ["gogocash"] },
  });
  for (const [ns] of namespaces)
    census.namespace(ns, { type: "collection", options: {}, indexes: [] });
  for (const [ns, docs] of namespaces) for (const raw of docs) census.push(ns, raw);
  return census.finish();
}

const USERS = ["gogocash.users", [doc(id(1)), doc(id(2))]];

test("ObjectId and string user_id references split by form, with orphans against users", () => {
  const withdraws = sourceOf(result, `${FIXTURE_DB}.withdraws`, "/user_id", "user_id");
  assert.equal(withdraws.kind, "listed");
  assert.deepEqual(withdraws.target, { ns: `${FIXTURE_DB}.users`, status: "present" });
  assert.equal(withdraws.references, 4);
  assert.deepEqual(withdraws.forms, { objectId: 2, string_hex24: 1, string_other: 1 });
  assert.equal(withdraws.resolvable, 3);
  assert.equal(withdraws.matched, 2);
  assert.equal(withdraws.orphans, 1);
  assert.equal(withdraws.orphan_targets, 1);
  assert.equal(withdraws.unresolvable, 1);
  assert.equal(withdraws.distinct_targets, 3);
  assert.deepEqual(withdraws.tickets, [
    {
      reason: "orphan",
      missing_id: idOf(99),
      references: 1,
      documents: 1,
      ids: [idOf(203)],
      ids_omitted: 0,
    },
    { reason: "unresolvable", references: 1, documents: 1, ids: [idOf(204)], ids_omitted: 0 },
  ]);

  // usermycashbacks.user_id is not in the collection's code contract, so it
  // is reported as <key:undeclared>; the scan still finds it by its stored
  // name, so the user-key map keeps the source and its relation.
  const balances = sourceOf(
    result,
    `${FIXTURE_DB}.usermycashbacks`,
    "/<key:undeclared>",
    "user_id",
  );
  assert.equal(balances.references, 2);
  assert.deepEqual(balances.forms, { objectId: 1, string_hex24: 1 });
  assert.equal(balances.matched, 2);
  assert.equal(balances.orphans, 0);
  assert.deepEqual(balances.tickets, []);
});

test("referred_by: an orphan ObjectId and an unresolvable string are both ticketed", () => {
  const referredBy = sourceOf(result, `${FIXTURE_DB}.users`, "/referred_by", "referred_by");
  assert.equal(referredBy.references, 3);
  assert.deepEqual(referredBy.forms, { objectId: 2, string_other: 1 });
  assert.equal(referredBy.matched, 1);
  assert.equal(referredBy.orphans, 1);
  assert.equal(referredBy.unresolvable, 1);
  assert.deepEqual(referredBy.tickets, [
    {
      reason: "orphan",
      missing_id: idOf(99),
      references: 1,
      documents: 1,
      ids: [idOf(3)],
      ids_omitted: 0,
    },
    { reason: "unresolvable", references: 1, documents: 1, ids: [idOf(4)], ids_omitted: 0 },
  ]);
});

test("mycashback_linked_ids resolve against usermycashbacks with the resolver's normalisation", () => {
  const links = sourceOf(
    result,
    `${FIXTURE_DB}.users`,
    "/mycashback_linked_ids/*",
    "mycashback_link",
  );
  assert.deepEqual(links.target, { ns: `${FIXTURE_DB}.usermycashbacks`, status: "present" });
  assert.equal(links.references, 6);
  assert.deepEqual(links.forms, { objectId: 4, string_hex24: 2 });
  assert.equal(links.resolvable, 6);
  assert.equal(links.matched, 0);
  assert.equal(links.orphans, 6);
  assert.equal(links.orphan_targets, 3);
  assert.equal(links.distinct_targets, 3);
  assert.equal(links.max_references_per_target, 2);
  assert.deepEqual(links.tickets, [
    {
      reason: "orphan",
      missing_id: idOf(101),
      references: 2,
      documents: 1,
      ids: [idOf(1)],
      ids_omitted: 0,
    },
    {
      reason: "orphan",
      missing_id: idOf(102),
      references: 2,
      documents: 1,
      ids: [idOf(2)],
      ids_omitted: 0,
    },
    {
      reason: "orphan",
      missing_id: idOf(103),
      references: 2,
      documents: 2,
      ids: [idOf(3), idOf(4)],
      ids_omitted: 0,
    },
  ]);
});

test("the map lists exactly the fixture's sources, and its targets with their id forms", () => {
  const map = result.sections.references.user_key_map;
  assert.deepEqual(
    map.map((s) => [s.ns, pointerOf(s.path), s.relation]),
    [
      [`${FIXTURE_DB}.usermycashbacks`, "/<key:undeclared>", "user_id"],
      [`${FIXTURE_DB}.users`, "/mycashback_linked_ids/*", "mycashback_link"],
      [`${FIXTURE_DB}.users`, "/referred_by", "referred_by"],
      [`${FIXTURE_DB}.withdraws`, "/user_id", "user_id"],
    ],
  );
  assert.deepEqual(result.sections.references.targets, [
    {
      ns: `${FIXTURE_DB}.usermycashbacks`,
      documents: 3,
      id_forms: { objectId: 2, string_other: 1 },
    },
    { ns: `${FIXTURE_DB}.users`, documents: 5, id_forms: { objectId: 5 } },
  ]);
  assert.deepEqual(result.sections.references.totals, {
    sources: 4,
    candidate_sources: 0,
    references: 15,
    orphans: 8,
    unresolvable: 2,
    tickets: 7,
  });
});

test("assigned_user_id, converted_user_id and referrer_id resolve against users", () => {
  const out = censusOf([
    USERS,
    [
      "gogocash.withdraw_fee_coupons",
      [
        doc(id(11), objectId("assigned_user_id", oid(1))),
        doc(id(12), objectId("assigned_user_id", oid(77))),
      ],
    ],
    [
      "gogocash.referralvisits",
      [
        doc(id(21), str("converted_user_id", oidHex(2))),
        doc(id(22)),
        doc(id(23), nul("converted_user_id")),
      ],
    ],
    ["gogocash.referralpayouts", [doc(id(31), objectId("referrer_id", oid(2)))]],
    ["gogocash.quest_account_transitions", [doc(id(41), str("referrer_id", ""))]],
  ]);
  const assigned = sourceOf(
    out,
    "gogocash.withdraw_fee_coupons",
    "/assigned_user_id",
    "assigned_user_id",
  );
  assert.equal(assigned.matched, 1);
  assert.equal(assigned.orphans, 1);
  assert.deepEqual(assigned.tickets, [
    {
      reason: "orphan",
      missing_id: idOf(77),
      references: 1,
      documents: 1,
      ids: [idOf(12)],
      ids_omitted: 0,
    },
  ]);
  const converted = sourceOf(
    out,
    "gogocash.referralvisits",
    "/converted_user_id",
    "converted_user_id",
  );
  assert.equal(converted.references, 2);
  assert.deepEqual(converted.forms, { null: 1, string_hex24: 1 });
  assert.equal(converted.matched, 1);
  assert.equal(converted.unresolvable, 0);
  assert.equal(sourceOf(out, "gogocash.referralpayouts", "/referrer_id", "referrer_id").matched, 1);
  const empty = sourceOf(out, "gogocash.quest_account_transitions", "/referrer_id", "referrer_id");
  assert.deepEqual(empty.forms, { empty_string: 1 });
  assert.equal(empty.resolvable, 0);
  assert.equal(empty.unresolvable, 0);
});

test("actor_key is mapped by form and never joined: the census holds no analytics secret", () => {
  const userKey = `u:${"ab".repeat(16)}`;
  const out = censusOf([
    USERS,
    [
      "gogocash.quest_task_activities",
      [
        doc(id(51), str("actor_key", userKey)),
        doc(id(52), str("actor_key", `c:${"cd".repeat(16)}`)),
        doc(id(53), str("actor_key", userKey)),
        doc(id(54), str("actor_key", "canary-actor")),
      ],
    ],
  ]);
  const actor = sourceOf(out, "gogocash.quest_task_activities", "/actor_key", "actor_key");
  assert.deepEqual(actor.target, { status: "not_joinable" });
  assert.equal(actor.references, 4);
  assert.deepEqual(actor.forms, { consent_actor_key: 1, string_other: 1, user_actor_key: 2 });
  assert.equal(actor.resolvable, 3);
  assert.equal(actor.matched, 0);
  assert.equal(actor.orphans, 0);
  assert.equal(actor.unresolvable, 1);
  assert.equal(actor.distinct_targets, 2);
  assert.equal(actor.max_references_per_target, 2);
  assert.deepEqual(actor.tickets, [
    { reason: "unresolvable", references: 1, documents: 1, ids: [idOf(54)], ids_omitted: 0 },
  ]);
});

test("support-thread membership: gogocash_user_id, the in_app channel_user_id, and messages by thread", () => {
  const out = censusOf([
    USERS,
    [
      "gogocash.support_threads",
      [
        doc(
          id(61),
          str("channel", "in_app"),
          str("channel_user_id", oidHex(1)),
          objectId("gogocash_user_id", oid(1)),
        ),
        doc(
          id(62),
          str("channel", "line_oa"),
          str("channel_user_id", "Ucanary-line-user"),
          nul("gogocash_user_id"),
        ),
        // channel_user_id before channel: membership must not depend on field order.
        doc(id(63), str("channel_user_id", oidHex(55)), str("channel", "in_app")),
      ],
    ],
    [
      "gogocash.support_messages",
      [doc(id(71), objectId("thread_id", oid(61))), doc(id(72), objectId("thread_id", oid(69)))],
    ],
  ]);
  const member = sourceOf(
    out,
    "gogocash.support_threads",
    "/gogocash_user_id",
    "support_thread_member",
  );
  assert.equal(member.references, 2);
  assert.deepEqual(member.forms, { null: 1, objectId: 1 });
  assert.equal(member.matched, 1);
  const inApp = sourceOf(
    out,
    "gogocash.support_threads",
    "/channel_user_id",
    "support_thread_in_app_member",
  );
  assert.equal(inApp.references, 2, "the LINE thread's provider id is not a user key");
  assert.deepEqual(inApp.forms, { string_hex24: 2 });
  assert.equal(inApp.matched, 1);
  assert.deepEqual(inApp.tickets, [
    {
      reason: "orphan",
      missing_id: idOf(55),
      references: 1,
      documents: 1,
      ids: [idOf(63)],
      ids_omitted: 0,
    },
  ]);
  const messages = sourceOf(
    out,
    "gogocash.support_messages",
    "/thread_id",
    "support_message_thread",
  );
  assert.deepEqual(messages.target, { ns: "gogocash.support_threads", status: "present" });
  assert.equal(messages.matched, 1);
  assert.deepEqual(messages.tickets, [
    {
      reason: "orphan",
      missing_id: idOf(69),
      references: 1,
      documents: 1,
      ids: [idOf(72)],
      ids_omitted: 0,
    },
  ]);
  assert.deepEqual(
    out.sections.references.targets.map((t) => [t.ns, t.documents]),
    [
      ["gogocash.support_threads", 3],
      ["gogocash.users", 2],
    ],
  );
});

test("nested references count per item; unlisted *_user_id paths are candidates without tickets", () => {
  const out = censusOf([
    USERS,
    [
      "gogocash.campaign_recipients",
      [
        doc(
          id(81),
          arr(
            "participants",
            (i) => sub(i, objectId("user_id", oid(1))),
            (i) => sub(i, objectId("user_id", oid(88))),
          ),
        ),
      ],
    ],
    [
      "gogocash.quest_task_progress",
      [
        doc(id(91), objectId("beneficiary_user_id", oid(2))),
        doc(id(92), objectId("beneficiary_user_id", oid(93))),
      ],
    ],
    ["gogocash.pdpa-consent", [doc(id(95), str("userId", oidHex(1)))]],
  ]);
  const nested = sourceOf(
    out,
    "gogocash.campaign_recipients",
    // campaign_recipients declares neither participants nor its fields.
    "/<key:undeclared>/*/<key:undeclared>",
    "user_id",
  );
  assert.equal(nested.references, 2);
  assert.equal(nested.matched, 1);
  assert.equal(nested.orphans, 1);
  const beneficiary = sourceOf(
    out,
    "gogocash.quest_task_progress",
    "/beneficiary_user_id",
    "candidate",
  );
  assert.equal(beneficiary.kind, "candidate");
  assert.equal(beneficiary.matched, 1);
  assert.equal(beneficiary.orphans, 1);
  assert.deepEqual(beneficiary.tickets, []);
  const camel = sourceOf(out, "gogocash.pdpa-consent", "/userId", "candidate");
  assert.equal(camel.matched, 1);
  assert.equal(out.sections.references.totals.candidate_sources, 2);
});

test("with no users in the archive, references are orphans of the archive and say why", () => {
  const out = censusOf([["other.withdraws", [doc(id(1), objectId("user_id", oid(1)))]]]);
  const source = sourceOf(out, "other.withdraws", "/user_id", "user_id");
  assert.deepEqual(source.target, { ns: "other.users", status: "absent" });
  assert.equal(source.orphans, 1);
});

test("a level that becomes a <map> across documents merges into one source", () => {
  const keyed = (from, to) =>
    Array.from({ length: to - from + 1 }, (_, k) =>
      sub(`k${String(from + k).padStart(2, "0")}`, objectId("user_id", oid(1))),
    );
  const out = censusOf([
    USERS,
    [
      "gogocash.ledgers",
      [doc(id(5), sub("byUser", ...keyed(1, 30))), doc(id(6), sub("byUser", ...keyed(31, 55)))],
    ],
  ]);
  const merged = sourceOf(out, "gogocash.ledgers", "/byUser/<map>/user_id", "user_id");
  assert.equal(merged.references, 55);
  assert.equal(merged.matched, 55);
  assert.equal(out.sections.references.user_key_map.length, 1);
});

test("orphan ticket id lists are capped and say what they omit", () => {
  const docs = Array.from({ length: 25 }, (_, k) => doc(id(k + 1), objectId("user_id", oid(999))));
  const out = censusOf([USERS, ["gogocash.withdraws", docs]]);
  const [ticket] = sourceOf(out, "gogocash.withdraws", "/user_id", "user_id").tickets;
  assert.equal(ticket.documents, 25);
  assert.equal(ticket.ids.length, 20);
  assert.equal(ticket.ids_omitted, 5);
});

test("no references output holds a fixture or test value", () => {
  const local = censusOf([
    USERS,
    [
      "gogocash.support_threads",
      [doc(id(62), str("channel", "line_oa"), str("channel_user_id", "Ucanary-line-user"))],
    ],
    ["gogocash.quest_task_activities", [doc(id(54), str("actor_key", "canary-actor"))]],
  ]);
  for (const record of [result, local]) {
    const { json, markdown } = renderReport(record);
    const text = `${json}${markdown}`;
    for (const canary of [
      ...CANARIES,
      "Ucanary-line-user",
      "canary-actor",
      oidHex(99),
      oidHex(103),
    ]) {
      assert.ok(!text.includes(canary), `canary ${canary} leaked`);
    }
  }
});
