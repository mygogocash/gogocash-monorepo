// The D2 law over generated documents:
//   equivalentV1(raw, toMongo(model, toPg(model, raw))).equal
// for a synthetic all-types contract, the real users, usermycashbacks, offers
// and withdraws contracts, and a namespace with no contract. The codec keeps
// the stronger property too: the bytes come back identical.

import { describe, expect, it } from "vitest";

import { equivalentV1 } from "../../src/equivalence.ts";
import {
  modelFor,
  rawOnlyModel,
  type TransformModel,
} from "../../src/transform/model.ts";
import { toMongo } from "../../src/transform/to-mongo.ts";
import { toPg } from "../../src/transform/to-pg.ts";
import { allTypesContract, generateDocument, loadContract } from "./generators.ts";
import { forEachCase, propertyCases, propertySeed } from "./prng.ts";

const MODELS: readonly (readonly [string, TransformModel])[] = [
  ["all-types", modelFor(allTypesContract())],
  ["users", modelFor(loadContract("users"))],
  ["usermycashbacks", modelFor(loadContract("usermycashbacks"))],
  ["offers", modelFor(loadContract("offers"))],
  ["withdraws", modelFor(loadContract("withdraws"))],
  ["raw-only", rawOnlyModel({ db: "scratch", collection: "tmp" })],
];

const CASES = propertyCases();
const SEED = propertySeed();
// Explicit: about 2 ms a case leaves headroom on a loaded machine.
const TIMEOUT = Math.max(60_000, CASES * 5);

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

describe("toPg then toMongo over generated documents", () => {
  it(
    `keeps the v1 law and the bytes (${CASES} cases, seed ${SEED})`,
    () => {
      const seen = {
        refused: 0,
        ambiguous: 0,
        unrepresentable: 0,
        envelope: 0,
        ejsonExtras: 0,
        children: 0,
        anomalies: 0,
        nullPresent: 0,
      };
      forEachCase("roundtrip", CASES, SEED, (rng, index) => {
        const [label, model] = MODELS[index % MODELS.length]!;
        const raw = generateDocument(rng, model);
        let rows;
        try {
          rows = toPg(model, raw);
        } catch (error) {
          // Three refusals by design, nothing else may throw: users refuses a
          // non-ObjectId _id (no link-owner key), a scalar key refuses an _id
          // of another type whose key text would collide, and any key refuses
          // a string _id with no canonical text (its hex is a valid text too).
          const code = (error as { code?: unknown }).code;
          const key = model.slots[0]!.shape;
          if (code === "id-unrepresentable") {
            seen.unrepresentable += 1;
            return;
          }
          if (label === "users" && code === "link-owner-id") {
            seen.refused += 1;
            return;
          }
          if (key.kind === "id" && key.tag === null && code === "id-ambiguous") {
            seen.ambiguous += 1;
            return;
          }
          throw error;
        }
        const back = toMongo(model, rows);
        const result = equivalentV1(raw, back);
        if (!result.equal) {
          const diffs = result.diffs.map((diff) => `${diff.path} ${diff.kind}`);
          throw new Error(`${label}: not v1-equal: ${diffs.join("; ")}`);
        }
        if (!sameBytes(raw, back)) throw new Error(`${label}: bytes differ`);
        const cells = rows.parent.cells;
        if (cells._extra_bson !== undefined) seen.envelope += 1;
        if (typeof cells._extra_ejson === "string") seen.ejsonExtras += 1;
        if (rows.children.length > 0) seen.children += 1;
        if (rows.anomalies.length > 0) seen.anomalies += 1;
        if ((cells._null_present as readonly string[]).length > 0) seen.nullPresent += 1;
      });
      // The generators reach every route, not only the easy one.
      if (CASES >= 600) {
        expect(seen.envelope).toBeGreaterThan(0);
        expect(seen.ejsonExtras).toBeGreaterThan(0);
        expect(seen.children).toBeGreaterThan(0);
        expect(seen.anomalies).toBeGreaterThan(0);
        expect(seen.nullPresent).toBeGreaterThan(0);
        expect(seen.ambiguous).toBeGreaterThan(0);
        expect(seen.unrepresentable).toBeGreaterThan(0);
      }
      expect(seen.refused + seen.ambiguous).toBeLessThan(Math.max(1, CASES / 50));
      // About one raw-only document in nine draws the invalid-UTF-8 string _id.
      expect(seen.unrepresentable).toBeLessThan(Math.max(1, CASES / 25));
    },
    TIMEOUT,
  );
});
