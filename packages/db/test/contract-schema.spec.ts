import { describe, expect, it } from "vitest";

import type { Contract, ContractPath } from "../src/contract.ts";
import { validateContract } from "../src/validate-contract.ts";

function path(
  segments: string[],
  overrides: Partial<ContractPath> = {},
): ContractPath {
  return {
    segments,
    declared_types: ["string"],
    observed_types: null,
    presence: null,
    disposition: "migrate",
    null_meaning_post_flip: "undecided",
    fidelity: "none",
    type_tag: false,
    money: null,
    constraints: [],
    source: "code",
    ...overrides,
  };
}

export function usersContract(overrides: Partial<Contract> = {}): Contract {
  return {
    contract_version: 1,
    transform_version: 0,
    relation: "v1",
    namespace: { db: null, collection: "users" },
    source: "code",
    code_refs: [
      {
        file: "apps/api/src/user/schemas/user.schema.ts",
        symbol: "User",
        kind: "createForClass",
      },
    ],
    options: {
      timestamps: true,
      autoIndex: false,
      versionKey: "__v",
      strict: true,
      collection_resolution: "pluralized",
    },
    paths: [
      path(["_id"], { declared_types: ["objectId"] }),
      path(["email"]),
      path(["balance"], {
        declared_types: ["double"],
        money: { scale: 2, scale_kind: "fixed" },
      }),
    ],
    indexes: [
      {
        name: "email_1",
        key: [["email", 1]],
        unique: true,
        sparse: true,
        source: "code",
        autoIndex_effective: false,
      },
    ],
    collection_disposition: "migrate",
    ...overrides,
  };
}

const rules = (candidate: unknown) => {
  const result = validateContract(candidate);
  return result.ok
    ? []
    : result.errors.map((error) => `${error.at} ${error.rule}`);
};

describe("contract schema v0", () => {
  it("accepts a synthetic users contract", () => {
    expect(rules(usersContract())).toEqual([]);
  });

  it("requires all five presence buckets plus value when presence is known", () => {
    const contract = usersContract();
    contract.paths[1] = path(["email"], {
      presence: {
        missing: 1,
        null: 0,
        empty_string: 0,
        empty_array: 0,
        value: 4,
      } as never,
    });
    expect(rules(contract).length).toBeGreaterThan(0);
  });

  it("allows exclude-ephemeral only for issued, pending state", () => {
    for (const collection of [
      "telegram_auth_replays",
      "affiliate_mint_reservations",
    ]) {
      const contract = usersContract({
        namespace: { db: null, collection },
        collection_disposition: "exclude-ephemeral",
      });
      expect(rules(contract).length, collection).toBeGreaterThan(0);
    }
    for (const collection of ["siwe_nonces", "siwenonces", "rate_limit_hits"]) {
      expect(
        rules(
          usersContract({
            namespace: { db: null, collection },
            collection_disposition: "exclude-ephemeral",
          }),
        ),
        collection,
      ).toEqual([]);
    }
  });

  it("rejects a source outside code, preview and live", () => {
    expect(
      rules(usersContract({ source: "guess" as never })).length,
    ).toBeGreaterThan(0);
  });

  it("requires mongo_enforced on every constraint", () => {
    const contract = usersContract();
    contract.paths[1] = path(["email"], {
      constraints: [{ kind: "unique", ref: "email_1" } as never],
    });
    expect(rules(contract).length).toBeGreaterThan(0);
  });

  it("a live contract must know whether Mongo enforces each constraint", () => {
    const contract = usersContract({ source: "live" });
    contract.paths[1] = path(["email"], {
      source: "live",
      constraints: [
        { kind: "unique", mongo_enforced: "unknown", ref: "email_1" },
      ],
    });
    expect(rules(contract).length).toBeGreaterThan(0);
    contract.paths[1].constraints[0]!.mongo_enforced = "yes";
    expect(rules(contract)).toEqual([]);
  });

  it("accepts the code-derived default-null and ref:<Model> constraint kinds, and nothing looser", () => {
    const withKind = (kind: string) => {
      const contract = usersContract();
      contract.paths[1] = path(["email"], {
        constraints: [{ kind, mongo_enforced: "no", ref: "x#UserSchema" }],
      });
      return rules(contract);
    };
    expect(withKind("default-null")).toEqual([]);
    expect(withKind("ref:User")).toEqual([]);
    expect(withKind("ref:UserMyCashback")).toEqual([]);
    for (const bad of ["ref:", "ref:User Name", "ref:user;drop", "foreign", "default_null"]) {
      expect(withKind(bad).length, bad).toBeGreaterThan(0);
    }
  });

  it("errors name a location and a rule, never a value", () => {
    const result = validateContract({
      ...usersContract(),
      namespace: { db: null, collection: "canary-91ae" },
      relation: "v9",
    });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("canary-91ae");
  });
});
