// @vitest-environment happy-dom
/**
 * Recent records in the command palette (#5796, slice 3): the last records
 * this admin opened, in this browser only. The stored value is ids, never a
 * name, email or phone. Each admin has their own list. A blocked site-data
 * store does not throw.
 */
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const post = vi.hoisted(() => vi.fn());
vi.mock("@/lib/axios/client", () => ({
  default: { post },
}));

import {
  clearAllRecentRecords,
  clearRecentRecords,
  forgetRecentRecord,
  isMissingRecord,
  missingRecordWords,
  probeRecentRecord,
  readRecentRecords,
  rememberRecentRecord,
} from "./recentPaletteRecords";

const ADMIN_A = "admin-a";
const ADMIN_B = "admin-b";
const ID = "665f1c2e9b1d4a0012345678";
const OTHER_ID = "665f1c2e9b1d4a0012345679";
const EMAIL = "ada@example.com";
const PHONE = "0812345678";
const NAME = "Ada Lovelace";

function storedText(): string {
  const parts: string[] = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index) ?? "";
    parts.push(`${key}=${localStorage.getItem(key) ?? ""}`);
  }
  return parts.join("\n");
}

/**
 * Site data blocked. "access": reading `localStorage` itself throws, as
 * Chrome does; "read": the storage is there but every call on it throws.
 * The same two shapes as the theme store (#5753, #5705).
 */
function blockStorage(how: "access" | "read") {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const refuse = () => {
    throw new DOMException("The operation is insecure.", "SecurityError");
  };
  Object.defineProperty(
    globalThis,
    "localStorage",
    how === "access"
      ? { configurable: true, get: refuse }
      : {
          configurable: true,
          value: { getItem: refuse, setItem: refuse, removeItem: refuse },
        },
  );
  return () => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
  };
}

beforeEach(() => {
  localStorage.clear();
  post.mockReset();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("recent palette records (#5796 slice 3)", () => {
  it("stores the record id only, never a name, email or phone", () => {
    rememberRecentRecord(ADMIN_A, {
      id: ID,
      name: NAME,
      email: EMAIL,
      phone: PHONE,
    });
    const text = storedText();
    expect(text).toContain(ID);
    expect(text).not.toContain(EMAIL);
    expect(text).not.toContain(PHONE);
    expect(text).not.toContain(NAME);
    expect(text).not.toContain("Ada");
    expect(readRecentRecords(ADMIN_A)).toEqual([ID]);

    rememberRecentRecord(ADMIN_A, EMAIL);
    rememberRecentRecord(ADMIN_A, PHONE);
    rememberRecentRecord(ADMIN_A, NAME);
    rememberRecentRecord(ADMIN_A, "+66812345678");
    const after = storedText();
    expect(after).not.toContain(EMAIL);
    expect(after).not.toContain(PHONE);
    expect(after).not.toContain(NAME);
    expect(after).not.toContain("+66812345678");
    expect(readRecentRecords(ADMIN_A)).toEqual([ID]);
  });

  it("keeps each admin's ids apart, newest first, and drops a repeat", () => {
    rememberRecentRecord(ADMIN_A, ID);
    rememberRecentRecord(ADMIN_B, OTHER_ID);
    expect(readRecentRecords(ADMIN_A)).toEqual([ID]);
    expect(readRecentRecords(ADMIN_B)).toEqual([OTHER_ID]);

    rememberRecentRecord(ADMIN_A, OTHER_ID);
    rememberRecentRecord(ADMIN_A, ID);
    expect(readRecentRecords(ADMIN_A)).toEqual([ID, OTHER_ID]);
    expect(readRecentRecords(ADMIN_B)).toEqual([OTHER_ID]);
  });

  it("keeps at most 10 ids, dropping the oldest", () => {
    const hex = (n: number) =>
      `665f1c2e9b1d4a00123456${n.toString(16).padStart(2, "0")}`;
    for (let n = 0; n < 11; n += 1) {
      rememberRecentRecord(ADMIN_A, hex(n));
    }
    const ids = readRecentRecords(ADMIN_A);
    expect(ids).toHaveLength(10);
    expect(ids[0]).toBe(hex(10));
    expect(ids).not.toContain(hex(0));
    expect(storedText()).not.toContain(hex(0));
  });

  it("never stores an order number or a digit string that may be a phone", () => {
    for (const raw of [
      "66812345678",
      "812345678",
      "5001",
      "66-8123-4567",
      "ORD-123456",
      "Ada1",
    ]) {
      rememberRecentRecord(ADMIN_A, raw);
    }
    expect(readRecentRecords(ADMIN_A)).toEqual([]);
    expect(storedText()).toBe("");
  });

  it("clears every admin's list on sign-out, and leaves other site data", () => {
    rememberRecentRecord(ADMIN_A, ID);
    rememberRecentRecord(ADMIN_B, OTHER_ID);
    localStorage.setItem("mock_authenticated", "true");
    clearAllRecentRecords();
    expect(readRecentRecords(ADMIN_A)).toEqual([]);
    expect(readRecentRecords(ADMIN_B)).toEqual([]);
    expect(localStorage.getItem("mock_authenticated")).toBe("true");
  });

  it("clears one admin's list and can drop a single id", () => {
    rememberRecentRecord(ADMIN_A, ID);
    rememberRecentRecord(ADMIN_A, OTHER_ID);
    rememberRecentRecord(ADMIN_B, ID);
    forgetRecentRecord(ADMIN_A, OTHER_ID);
    expect(readRecentRecords(ADMIN_A)).toEqual([ID]);
    clearRecentRecords(ADMIN_A);
    expect(readRecentRecords(ADMIN_A)).toEqual([]);
    expect(readRecentRecords(ADMIN_B)).toEqual([ID]);
    expect(storedText()).not.toContain(OTHER_ID);
  });

  it.each(["access", "read"] as const)(
    "does not throw when site data is blocked (%s)",
    (how) => {
      const restore = blockStorage(how);
      try {
        expect(() =>
          rememberRecentRecord(ADMIN_A, { id: ID, email: EMAIL, name: NAME }),
        ).not.toThrow();
        expect(() => readRecentRecords(ADMIN_A)).not.toThrow();
        expect(readRecentRecords(ADMIN_A)).toEqual([]);
        expect(() => forgetRecentRecord(ADMIN_A, ID)).not.toThrow();
        expect(() => clearRecentRecords(ADMIN_A)).not.toThrow();
      } finally {
        restore();
      }
    },
  );

  it("treats a 404 or an empty lookup as a record that can no longer be opened, and a 403 as a refusal", async () => {
    expect(isMissingRecord({ status: 404 })).toBe(true);
    expect(isMissingRecord({ response: { status: 404 } })).toBe(true);
    expect(isMissingRecord({ status: 403 })).toBe(false);
    expect(isMissingRecord({ status: 500 })).toBe(false);
    expect(
      missingRecordWords(new Error("Request failed with status code 404")),
    ).toBe("This record is no longer available.");

    post.mockResolvedValueOnce({ data: { members: [], records: [] } });
    await expect(probeRecentRecord(ID)).rejects.toMatchObject({ status: 404 });

    post.mockRejectedValueOnce({
      status: 403,
      message: "Outside your markets.",
    });
    await expect(probeRecentRecord(ID)).rejects.toMatchObject({ status: 403 });

    post.mockResolvedValueOnce({
      data: { members: [{ userId: ID }], records: [] },
    });
    await expect(probeRecentRecord(ID)).resolves.toBeUndefined();
    expect(post).toHaveBeenCalledWith("/admin/lookup", { q: ID });
    const body = JSON.stringify(post.mock.calls);
    expect(body).not.toContain(EMAIL);
    expect(body).not.toContain(NAME);
  });
});
