import { describe, expect, it } from "vitest";

import { birthTextToIso, profileEditStart } from "./memberEdit";

describe("profileEditStart (board 2B, owner, 25 Oct 2026)", () => {
  it("given a member > one row per email and phone, the values on file remembered", () => {
    const start = profileEditStart({
      emails: ["Somchai@Example.com", " somchai.work@example.com "],
      mobiles: ["+66812345678"],
      username: "somchai.p",
      fullName: "Somchai Jaidee",
      gender: "Male",
      birthdate: "1994-05-12T00:00:00.000Z",
    });
    expect(start.draft.emailRows.map((row) => row.value)).toEqual([
      "Somchai@Example.com",
      "somchai.work@example.com",
    ]);
    expect(start.draft.mobileRows.map((row) => row.value)).toEqual([
      "+66812345678",
    ]);
    expect([...start.initialEmails]).toEqual([
      "somchai@example.com",
      "somchai.work@example.com",
    ]);
    expect([...start.initialMobiles]).toEqual(["+66812345678"]);
    // #5314: the box is the username; a full name never fills it.
    expect(start.draft.fullName).toBe("somchai.p");
    expect(start.draft.gender).toBe("Male");
    expect(start.draft.birthdate).toBe("1994-05-12");
    expect(start.birthText).toBe("12/05/1994");
  });

  it("given no contacts and no birth date > one empty row each, an empty date", () => {
    const start = profileEditStart({});
    expect(start.draft.emailRows.map((row) => row.value)).toEqual([""]);
    expect(start.draft.mobileRows.map((row) => row.value)).toEqual([""]);
    expect(start.draft.birthdate).toBe("");
    expect(start.birthText).toBe("");
  });
});

describe("birthTextToIso", () => {
  it("given dd/mm/yyyy > the stored ISO date", () => {
    expect(birthTextToIso("12/05/1994")).toBe("1994-05-12");
    expect(birthTextToIso(" 1/5/1994 ")).toBe("1994-05-01");
  });

  it("given nothing > an empty date, which clears it", () => {
    expect(birthTextToIso("")).toBe("");
    expect(birthTextToIso("   ")).toBe("");
  });

  it("given a date that does not exist or another layout > null", () => {
    expect(birthTextToIso("31/02/1994")).toBeNull();
    expect(birthTextToIso("1994-05-12")).toBeNull();
    expect(birthTextToIso("12/13/1994")).toBeNull();
    expect(birthTextToIso("12/05/94")).toBeNull();
  });
});
