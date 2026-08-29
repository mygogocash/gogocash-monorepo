import { describe, expect, it } from "vitest";
import {
  mockMyCashbackContactForUserId,
  mockMyCashbackPhoneE164,
  mockPhoneMatchKey,
} from "@/lib/mockMyCashbackContact";

describe("mockMyCashbackContact", () => {
  it("does not reuse the GoGoCash Thai mobile prefix +668", () => {
    expect(mockMyCashbackPhoneE164(1)).toBe("+66910000001");
    expect(mockMyCashbackPhoneE164(1).startsWith("+668")).toBe(false);
  });

  it("maps u2 to mcb_2@example.com", () => {
    expect(mockMyCashbackContactForUserId("u2")).toEqual({
      email: "mcb_2@example.com",
      phone: "+66910000001",
    });
  });

  it("treats national and E.164 Thai mobiles as the same key", () => {
    expect(mockPhoneMatchKey("0910000001")).toBe(
      mockPhoneMatchKey("+66910000001"),
    );
  });
});
