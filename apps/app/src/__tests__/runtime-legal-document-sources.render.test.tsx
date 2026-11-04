import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { bundled, storage } = vi.hoisted(() => ({
  bundled: { load: null as null | ((slug: string) => Promise<unknown>) },
  storage: {
    getItem: vi.fn<() => Promise<string | null>>(),
    removeItem: vi.fn<() => Promise<void>>(),
    setItem: vi.fn<() => Promise<void>>(),
  },
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: storage,
}));
vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ apiUrl: "https://api.example.test" }),
}));
vi.mock("@mobile/legal/bundledLegalDocuments", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/legal/bundledLegalDocuments")>();
  return {
    ...actual,
    loadBundledLegalDocument: (slug: string) =>
      (bundled.load ?? actual.loadBundledLegalDocument)(slug),
  };
});

import { bundledLegalDocuments } from "@mobile/legal/bundledLegalDocuments";
import { currentTermsOfServiceMarkdown } from "@mobile/legal/currentTermsOfServiceMarkdown";
import { sha256Hex } from "@mobile/legal/runtimeLegalDocuments";
import { useRuntimeLegalDocument } from "@mobile/legal/useRuntimeLegalDocument";

const terms22 = {
  ...bundledLegalDocuments["terms-of-service"],
  markdown: currentTermsOfServiceMarkdown,
};

function terms21() {
  const markdown = currentTermsOfServiceMarkdown
    .replaceAll("**Version:** 2.2", "**Version:** 2.1")
    .replaceAll("**เวอร์ชัน:** 2.2", "**เวอร์ชัน:** 2.1");
  return { ...terms22, contentSha256: sha256Hex(markdown), markdown, version: "2.1" };
}

/*
 * #3929 moved the bundled legal text into its own web chunk, so it is now one
 * of three asynchronous sources (bundled copy, device cache, API). None may
 * wait on another, and the newest copy must still win whatever order they
 * answer in.
 */
describe("useRuntimeLegalDocument > sources answering in any order", () => {
  beforeEach(() => {
    bundled.load = null;
    storage.getItem.mockReset().mockResolvedValue(null);
    storage.removeItem.mockReset().mockResolvedValue(undefined);
    storage.setItem.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  });

  it("given the bundled text never arrives > then the API copy still shows", async () => {
    bundled.load = () => new Promise(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify(terms22), { status: 200 })),
    );
    const { result } = renderHook(() => useRuntimeLegalDocument("terms-of-service"));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.document?.version).toBe("2.2");
    expect(result.current.document?.markdown).toContain("# Terms of Service");
  });

  it("given an older cached copy first and the bundled text later, offline > then the newer bundled text wins", async () => {
    let release: (value: unknown) => void = () => {};
    bundled.load = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    storage.getItem.mockResolvedValue(JSON.stringify({ document: terms21() }));
    const { result } = renderHook(() => useRuntimeLegalDocument("terms-of-service"));
    await waitFor(() => expect(result.current.document?.version).toBe("2.1"));
    expect(result.current.status).toBe("ready");

    // What loadBundledLegalDocument returns (bundledLegalDocuments.test.ts).
    await act(async () => release(terms22));
    expect(result.current.document?.version).toBe("2.2");
    expect(result.current.status).toBe("fallback");
  });

  it("given the bundled text fails and nothing else answers > then it reports unavailable", async () => {
    bundled.load = () => Promise.reject(new Error("chunk failed"));
    const { result } = renderHook(() => useRuntimeLegalDocument("terms-of-service"));
    await waitFor(() => expect(result.current.status).toBe("unavailable"));
    expect(result.current.document).toBeNull();
  });
});
