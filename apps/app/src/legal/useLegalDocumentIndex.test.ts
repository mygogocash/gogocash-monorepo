import { afterEach, describe, expect, it, vi } from "vitest";

import {
  LEGAL_INDEX_TTL_MS,
  loadLegalDocumentIndex,
  resetLegalDocumentIndexCacheForTests,
} from "./useLegalDocumentIndex";

function response(label = "Current Terms") {
  return new Response(
    JSON.stringify({
      documents: [
        {
          contentSha256: "a".repeat(64),
          effectiveAt: "2026-08-02T00:00:00.000Z",
          navigation: {
            footer: true,
            labelEn: label,
            labelTh: "เงื่อนไขปัจจุบัน",
            order: 1,
            profile: true,
          },
          publishedAt: "2026-08-02T00:00:00.000Z",
          slug: "terms-of-service",
          title: "Terms of Service",
          type: "terms_of_service",
          version: "2.2",
        },
      ],
    }),
    { headers: { "Content-Type": "application/json" }, status: 200 },
  );
}

afterEach(() => {
  resetLegalDocumentIndexCacheForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("legal index revalidation", () => {
  it("coalesces within the TTL and fetches new navigation metadata after expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-02T00:00:00.000Z"));
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(response())
      .mockResolvedValueOnce(response("Renamed Terms"));
    vi.stubGlobal("fetch", fetchImpl);

    await loadLegalDocumentIndex("https://api.example");
    await loadLegalDocumentIndex("https://api.example");
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    vi.setSystemTime(
      new Date(Date.now() + LEGAL_INDEX_TTL_MS + 1),
    );
    await expect(
      loadLegalDocumentIndex("https://api.example"),
    ).resolves.toMatchObject([
      { navigation: { labelEn: "Renamed Terms" } },
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("keeps the last successful index when background revalidation fails", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(response("Admin label"))
      .mockRejectedValueOnce(new Error("offline"));
    vi.stubGlobal("fetch", fetchImpl);
    const first = await loadLegalDocumentIndex("https://api.example");
    const refreshed = await loadLegalDocumentIndex(
      "https://api.example",
      true,
    );
    expect(refreshed).toEqual(first);
  });
});
