import { afterEach, describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "homeSoonTags";
  (globalThis as { __DEV__?: boolean }).__DEV__ = true;
});

import { applyDesignMixSoonTags } from "@mobile/design/designMix";
import type { CustomerServiceEntry } from "@mobile/navigation/customerServiceRegistry";

const service = (id: string): CustomerServiceEntry => ({
  id,
  label: id,
  href: `/${id}`,
  requiresAuth: false,
  state: "available",
});

describe("local design mix: Soon tags on the Home grid", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("applyDesignMixSoonTags > given the piece on and GoGoTrack on for this build > then GoLink is Soon and GoGoTrack opens its page", () => {
    // Owner, 2026-10-07: "add soon tags" on the GoLink and GoGoTrack tiles.
    // GoGoTrack page redesign (2026-10-23): the tile contradicted Profile,
    // which opens the page; where GoGoTrack is on, the tile opens it too.
    delete process.env.EXPO_PUBLIC_ENABLE_GOTOTRACK;
    const result = applyDesignMixSoonTags([service("shop"), service("golink"), service("gototrack")]);
    expect(result.map((entry) => [entry.id, entry.state])).toEqual([
      ["shop", "available"],
      ["golink", "comingSoon"],
      ["gototrack", "available"],
    ]);
  });

  it("applyDesignMixSoonTags > given GoGoTrack hidden for this build > then its tile stays Soon", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOTOTRACK", "0");
    const result = applyDesignMixSoonTags([service("golink"), service("gototrack")]);
    expect(result.map((entry) => [entry.id, entry.state])).toEqual([
      ["golink", "comingSoon"],
      ["gototrack", "comingSoon"],
    ]);
  });
});
