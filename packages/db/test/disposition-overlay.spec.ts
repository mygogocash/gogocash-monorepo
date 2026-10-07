import { describe, expect, it } from "vitest";

import {
  applyDispositionOverlay,
  DispositionOverlayError,
  parseDispositionOverlay,
  staleOverlayCollections,
} from "../src/disposition-overlay.ts";
import { contract, OBJECT_ID, rawOnly } from "./fixtures.ts";

describe("disposition overlay (#3026)", () => {
  it("accepts the plan §3 exclude-ephemeral map and ignores _notes", () => {
    const overlay = parseDispositionOverlay({
      _comment: "note",
      version: 1,
      collections: { rate_limit_hits: "exclude-ephemeral" },
    });
    expect(overlay).toEqual({
      version: 1,
      collections: { rate_limit_hits: "exclude-ephemeral" },
    });
  });

  it("rejects a bad disposition, an unknown key and a non-object root", () => {
    expect(() =>
      parseDispositionOverlay({
        version: 1,
        collections: { rate_limit_hits: "delete-me" },
      }),
    ).toThrow(DispositionOverlayError);
    expect(() =>
      parseDispositionOverlay({
        version: 1,
        collections: {},
        extra: true,
      }),
    ).toThrow(/unknown key extra/);
    expect(() => parseDispositionOverlay([])).toThrow(/root is not an object/);
  });

  it("applies only named collections and leaves others unchanged", () => {
    const rate = rawOnly(
      "rate_limit_hits",
      "apps/api/src/auth/mongo-rate-limit.store.ts",
    );
    const quest = rawOnly(
      "quest_conversion_score_operations",
      "apps/api/src/quest/operator.ts",
    );
    const users = contract("users", [OBJECT_ID]);
    const overlay = parseDispositionOverlay({
      version: 1,
      collections: { rate_limit_hits: "exclude-ephemeral" },
    });
    const applied = applyDispositionOverlay([rate, quest, users], overlay);
    expect(applied[0]!.collection_disposition).toBe("exclude-ephemeral");
    expect(applied[1]!.collection_disposition).toBe("unknown");
    expect(applied[2]!.collection_disposition).toBe("migrate");
    expect(applied[0]).not.toBe(rate);
    expect(applied[1]).toBe(quest);
  });

  it("lists overlay names that cover no contract", () => {
    const overlay = parseDispositionOverlay({
      version: 1,
      collections: {
        rate_limit_hits: "exclude-ephemeral",
        ghost_collection: "migrate",
      },
    });
    expect(
      staleOverlayCollections(overlay, new Set(["rate_limit_hits"])),
    ).toEqual(["ghost_collection"]);
  });
});
