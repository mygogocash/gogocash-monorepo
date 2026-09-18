import { describe, expect, it } from "vitest";

import {
  type InviterGetter,
  isCompleteInviteCode,
  lookUpInviter,
  normalizeInviteCode,
} from "@mobile/auth/inviterLookup";

/**
 * `GET /user/referrer/:code` is public and rate-limited hard, because six
 * characters is short enough to guess at. Every test here that counts calls is
 * guarding that budget for a real member, not being fussy.
 */
function fakeClient(answer: unknown | (() => unknown)) {
  const paths: string[] = [];
  const client = {
    get: (async (path: string) => {
      paths.push(path);
      return typeof answer === "function" ? (answer as () => unknown)() : answer;
    }) as InviterGetter["get"],
  };
  return { client: client as InviterGetter, paths };
}

const CARD = { picture: "https://cdn.example/nok.jpg", username: "นก" };

describe("normalizeInviteCode", () => {
  it("given lower case and separators > then folds to the stored form", () => {
    expect(normalizeInviteCode(" k7m2-qx ")).toBe("K7M2QX");
  });

  it("given letters that look like digits > then folds them to the digits", () => {
    // Read off a screenshot, O/I/L are guesses. The server folds them the same
    // way, so a friend who types what they see still lands on the real code.
    expect(normalizeInviteCode("OIL")).toBe("011");
  });
});

describe("isCompleteInviteCode", () => {
  it("given six characters after folding > then it is complete", () => {
    expect(isCompleteInviteCode("k7m2-qx")).toBe(true);
  });

  it("given a half-typed code > then it is not complete", () => {
    expect(isCompleteInviteCode("K7M2")).toBe(false);
  });

  it("given more than six characters > then it is not complete", () => {
    expect(isCompleteInviteCode("K7M2QXZ")).toBe(false);
  });
});

describe("lookUpInviter", () => {
  it("given a half-typed code > then never asks the server", async () => {
    const { client, paths } = fakeClient({ referrer: CARD });

    await expect(
      lookUpInviter({ apiUrl: "https://api.test", client, code: "K7M2" }),
    ).resolves.toBeNull();
    expect(paths).toEqual([]);
  });

  it("given a known code > then answers with the inviter", async () => {
    const { client, paths } = fakeClient({ referrer: CARD });

    await expect(
      lookUpInviter({ apiUrl: "https://api.test", client, code: " k7m2-qx " }),
    ).resolves.toEqual(CARD);
    // Asked for the FOLDED code, not the characters they typed.
    expect(paths).toEqual(["/user/referrer/K7M2QX"]);
  });

  it("given an inviter with no picture > then answers with the name alone", async () => {
    const { client } = fakeClient({ referrer: { picture: "  ", username: "นก" } });

    await expect(
      lookUpInviter({ apiUrl: "https://api.test", client, code: "K7M2QX" }),
    ).resolves.toEqual({ picture: null, username: "นก" });
  });

  it("given an unknown code > then answers null", async () => {
    const { client } = fakeClient({ referrer: null });

    await expect(
      lookUpInviter({ apiUrl: "https://api.test", client, code: "K7M2QQ" }),
    ).resolves.toBeNull();
  });

  it("given an answer with no usable name > then answers null", async () => {
    // A card we cannot show is the same to the friend as no card at all.
    const { client } = fakeClient({ referrer: { username: "   " } });

    await expect(
      lookUpInviter({ apiUrl: "https://api.test", client, code: "K7M2QX" }),
    ).resolves.toBeNull();
  });

  it("given the network fails > then answers like a miss instead of throwing", async () => {
    // Deliberate: a third "could not check" state would have to be explained on
    // the screen where people are already deciding whether to bother. The same
    // question can be answered from their referral page for thirty days.
    const { client } = fakeClient(() => {
      throw new Error("offline");
    });

    await expect(
      lookUpInviter({ apiUrl: "https://api.test", client, code: "K7M2QX" }),
    ).resolves.toBeNull();
  });

  it("given no API url and no client > then answers null rather than throwing", async () => {
    await expect(
      lookUpInviter({ apiUrl: null, code: "K7M2QX" }),
    ).resolves.toBeNull();
  });
});
