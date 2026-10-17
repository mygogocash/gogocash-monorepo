import { describe, expect, it } from "vitest";

import {
  usernameProblem,
  usernameToSave,
} from "@mobile/screens/guide/newMember/newMemberModel";

describe("new member · the username saves itself", () => {
  it("usernameProblem > given nothing typed > is fine (the name is optional)", () => {
    expect(usernameProblem("")).toBeNull();
    expect(usernameProblem("   ")).toBeNull();
  });

  it("usernameProblem > given 1 or 2 letters > is too short", () => {
    expect(usernameProblem("ab")).toBe("tooShort");
    expect(usernameProblem(" a ")).toBe("tooShort");
  });

  it("usernameProblem > given 3 or more letters > is fine", () => {
    expect(usernameProblem("มะลิ")).toBeNull();
    expect(usernameProblem("abc")).toBeNull();
  });

  it("usernameToSave > given a new valid name > returns it trimmed", () => {
    expect(usernameToSave("  มะลิ ", "")).toBe("มะลิ");
  });

  it("usernameToSave > given the name already saved > returns null", () => {
    expect(usernameToSave("มะลิ ", "มะลิ")).toBeNull();
  });

  it("usernameToSave > given an empty or too-short name > returns null", () => {
    expect(usernameToSave("", "มะลิ")).toBeNull();
    expect(usernameToSave("ab", "")).toBeNull();
  });
});
