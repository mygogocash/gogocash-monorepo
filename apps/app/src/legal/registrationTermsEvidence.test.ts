import { describe, expect, it, vi } from "vitest";

import { exchangeFirebaseIdToken } from "@mobile/auth/firebaseLogin";
import { exchangeLineAuth } from "@mobile/auth/lineLogin";
import { exchangeMiniPaySiweAuth } from "@mobile/auth/minipaySiwe";
import { exchangeTelegramAuth } from "@mobile/auth/telegramLogin";
import { exchangeTelegramMiniAppAuth } from "@mobile/auth/telegramMiniApp";
import { bundledLegalDocuments } from "./bundledLegalDocuments";
import { getRegistrationTermsEvidence } from "./registrationTermsEvidence";

const evidence = getRegistrationTermsEvidence(
  bundledLegalDocuments["terms-of-service"],
)!;

function failingFetch() {
  return vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
    new Response(JSON.stringify({ message: "rejected" }), {
      headers: { "Content-Type": "application/json" },
      status: 500,
    }),
  );
}

function sentBody(fetchImpl: ReturnType<typeof failingFetch>) {
  const init = fetchImpl.mock.calls[0]?.[1];
  if (!init) throw new Error("Expected a captured request.");
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

describe("registration Terms evidence", () => {
  it("derives the exact validated bundled version and digest", () => {
    expect(evidence).toEqual({
      terms_content_sha256:
        bundledLegalDocuments["terms-of-service"].contentSha256,
      terms_version: "2.2",
    });
    expect(
      getRegistrationTermsEvidence({
        ...bundledLegalDocuments["terms-of-service"],
        contentSha256: "invalid",
      }),
    ).toBeUndefined();
  });

  it("sends both fields through Firebase registration exchanges only with attestation", async () => {
    const fetchImpl = failingFetch();
    await expect(
      exchangeFirebaseIdToken({
        ageAttested: true,
        apiUrl: "https://api.example",
        fetchImpl,
        idToken: "firebase-token",
        intent: "register",
        termsEvidence: evidence,
      }),
    ).rejects.toThrow();
    expect(sentBody(fetchImpl)).toMatchObject({ age_attested: true, ...evidence });

    const loginFetch = failingFetch();
    await expect(
      exchangeFirebaseIdToken({
        apiUrl: "https://api.example",
        fetchImpl: loginFetch,
        idToken: "firebase-token",
        termsEvidence: evidence,
      }),
    ).rejects.toThrow();
    expect(sentBody(loginFetch)).not.toHaveProperty("terms_version");
  });

  it("sends both fields through LINE, Telegram widget/Mini App, and MiniPay exchanges", async () => {
    const lineFetch = failingFetch();
    await expect(
      exchangeLineAuth({
        accessToken: "line-token",
        ageAttested: true,
        apiUrl: "https://api.example",
        fetchImpl: lineFetch,
        profile: { userId: "line-user" },
        termsEvidence: evidence,
      }),
    ).rejects.toThrow();

    const telegramFetch = failingFetch();
    await expect(
      exchangeTelegramAuth({
        ageAttested: true,
        apiUrl: "https://api.example",
        fetchImpl: telegramFetch,
        payload: { auth_date: 1, first_name: "Test", hash: "hash", id: 1 },
        termsEvidence: evidence,
      }),
    ).rejects.toThrow();

    const miniAppFetch = failingFetch();
    await expect(
      exchangeTelegramMiniAppAuth({
        ageAttested: true,
        apiUrl: "https://api.example",
        fetchImpl: miniAppFetch,
        initData: "query_id=1&hash=hash",
        termsEvidence: evidence,
      }),
    ).rejects.toThrow();

    const miniPayFetch = failingFetch();
    await expect(
      exchangeMiniPaySiweAuth({
        address: "0x0000000000000000000000000000000000000001",
        ageAttested: true,
        apiUrl: "https://api.example",
        fetchImpl: miniPayFetch,
        message: "message",
        signature: `0x${"a".repeat(130)}`,
        termsEvidence: evidence,
      }),
    ).rejects.toThrow();

    for (const request of [lineFetch, telegramFetch, miniAppFetch, miniPayFetch]) {
      expect(sentBody(request)).toMatchObject({ age_attested: true, ...evidence });
    }
  });
});
