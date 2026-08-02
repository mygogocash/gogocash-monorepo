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

import { useRuntimeLegalDocument } from "@mobile/legal/useRuntimeLegalDocument";

describe("useRuntimeLegalDocument", () => {
  beforeEach(() => {
    storage.getItem.mockReset().mockResolvedValue(null);
    storage.removeItem.mockReset().mockResolvedValue(undefined);
    storage.setItem.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  });

  it("renders bundled Terms immediately and never blanks it on an offline refresh", async () => {
    const { result } = renderHook(() =>
      useRuntimeLegalDocument("terms-of-service"),
    );
    expect(result.current.document?.version).toBe("2.2");
    expect(result.current.document?.markdown).toContain("# Terms of Service");
    await waitFor(() => expect(result.current.status).toBe("fallback"));
    expect(result.current.document?.version).toBe("2.2");
  });

  it("reports an unavailable arbitrary document without throwing", async () => {
    const { result } = renderHook(() =>
      useRuntimeLegalDocument("program-rules"),
    );
    await waitFor(() => expect(result.current.status).toBe("unavailable"));
    expect(result.current.document).toBeNull();
  });
});
