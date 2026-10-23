import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { storage } = vi.hoisted(() => ({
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

import {
  useRuntimeLegalDocument,
  useRuntimeLegalRevision,
} from "@mobile/legal/useRuntimeLegalDocument";

describe("useRuntimeLegalDocument", () => {
  beforeEach(() => {
    storage.getItem.mockReset().mockResolvedValue(null);
    storage.removeItem.mockReset().mockResolvedValue(undefined);
    storage.setItem.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  });

  /*
   * #3929: the bundled text is its own web chunk, so the first render has no
   * text yet. Offline it still arrives from the bundle, and stays.
   */
  it("useRuntimeLegalDocument > given offline > then the bundled Terms text loads without the network and stays", async () => {
    const { result } = renderHook(() =>
      useRuntimeLegalDocument("terms-of-service"),
    );
    expect(result.current.document).toBeNull();
    expect(result.current.status).toBe("loading");
    await waitFor(() => expect(result.current.status).toBe("fallback"));
    expect(result.current.document?.version).toBe("2.2");
    expect(result.current.document?.markdown).toContain("# Terms of Service");
  });

  it("useRuntimeLegalRevision > given the first render > then the bundled revision is there with no text", async () => {
    const { result } = renderHook(() =>
      useRuntimeLegalRevision("terms-of-service"),
    );
    expect(result.current.revision).toMatchObject({
      slug: "terms-of-service",
      version: "2.2",
    });
    expect(result.current.revision?.contentSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.current.revision).not.toHaveProperty("markdown");
    expect(result.current.status).toBe("fallback");
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(result.current.status).toBe("fallback");
    expect(result.current.revision).not.toHaveProperty("markdown");
  });

  it("reports an unavailable arbitrary document without throwing", async () => {
    const { result } = renderHook(() =>
      useRuntimeLegalDocument("program-rules"),
    );
    await waitFor(() => expect(result.current.status).toBe("unavailable"));
    expect(result.current.document).toBeNull();
  });
});
