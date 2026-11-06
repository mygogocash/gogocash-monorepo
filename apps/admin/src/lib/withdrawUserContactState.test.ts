import { describe, expect, it } from "vitest";
import {
  allContactsVerifiedForSave,
  buildWithdrawUserContactSavePlan,
  contactRowVerified,
  createContactRow,
  emptyWithdrawUserEditDraft,
  genderSelectOptions,
  genderSelectStart,
  mergeContactValue,
  profileFieldForSave,
  rowNeedsOtp,
  usernameForSave,
} from "@/lib/withdrawUserContactState";

describe("mergeContactValue", () => {
  it("clears OTP state when value emptied", () => {
    const row = createContactRow("x@y.com");
    const next = mergeContactValue(row, "  ", new Set(), "email");
    expect(next.otpVerified).toBe(true);
    expect(next.value).toBe("  ");
  });

  it("marks on-file email as verified without OTP", () => {
    const row = createContactRow("");
    const initial = new Set(["a@b.com"]);
    const next = mergeContactValue(row, "A@B.COM", initial, "email");
    expect(next.otpVerified).toBe(true);
  });

  it("marks new email as needing verification", () => {
    const row = createContactRow("");
    const next = mergeContactValue(row, "new@x.com", new Set(), "email");
    expect(next.otpVerified).toBe(false);
  });
});

describe("rowNeedsOtp", () => {
  it("false for empty row", () => {
    const row = createContactRow("");
    expect(rowNeedsOtp(row, new Set(), "email")).toBe(false);
  });

  it("false when on file", () => {
    const row = { ...createContactRow("a@b.com"), otpVerified: false };
    expect(rowNeedsOtp(row, new Set(["a@b.com"]), "email")).toBe(false);
  });

  it("true when new and unverified", () => {
    const row = { ...createContactRow("new@x.com"), otpVerified: false };
    expect(rowNeedsOtp(row, new Set(), "email")).toBe(true);
  });
});

describe("contactRowVerified", () => {
  it("given empty value > then not verified", () => {
    expect(
      contactRowVerified(createContactRow(""), new Set(), "email", true),
    ).toBe(false);
  });

  it("given on-file email and channel verified > then verified", () => {
    const row = createContactRow("a@b.com");
    expect(contactRowVerified(row, new Set(["a@b.com"]), "email", true)).toBe(
      true,
    );
  });

  it("given on-file email but channel not verified > then not verified", () => {
    const row = createContactRow("a@b.com");
    expect(contactRowVerified(row, new Set(["a@b.com"]), "email", false)).toBe(
      false,
    );
  });

  it("given on-file email > then match is case-insensitive", () => {
    const row = createContactRow("A@B.COM");
    expect(contactRowVerified(row, new Set(["a@b.com"]), "email", true)).toBe(
      true,
    );
  });

  it("given new email OTP-verified this session > then verified", () => {
    const row = { ...createContactRow("new@x.com"), otpVerified: true };
    expect(contactRowVerified(row, new Set(), "email", false)).toBe(true);
  });

  it("given new email not yet OTP-verified > then not verified", () => {
    const row = { ...createContactRow("new@x.com"), otpVerified: false };
    expect(contactRowVerified(row, new Set(), "email", false)).toBe(false);
  });

  it("given on-file mobile and channel verified > then verified (exact match)", () => {
    const row = createContactRow("+66810000000");
    expect(
      contactRowVerified(row, new Set(["+66810000000"]), "mobile", true),
    ).toBe(true);
  });
});

describe("allContactsVerifiedForSave", () => {
  it("allows empty rows", () => {
    const rows = [createContactRow(""), createContactRow("  ")];
    expect(allContactsVerifiedForSave(rows, new Set(), "email")).toBe(true);
  });

  it("fails if any row needs OTP", () => {
    const rows = [{ ...createContactRow("n@x.com"), otpVerified: false }];
    expect(allContactsVerifiedForSave(rows, new Set(), "email")).toBe(false);
  });

  it("passes when new value verified", () => {
    const rows = [{ ...createContactRow("n@x.com"), otpVerified: true }];
    expect(allContactsVerifiedForSave(rows, new Set(), "email")).toBe(true);
  });
});

describe("buildWithdrawUserContactSavePlan", () => {
  it("omits an email channel with an unverified change without blocking ready mobiles", () => {
    const draft = emptyWithdrawUserEditDraft();
    draft.emailRows = [
      { ...createContactRow("new@example.com"), otpVerified: false },
    ];
    draft.mobileRows = [createContactRow("+66810000000")];

    expect(
      buildWithdrawUserContactSavePlan(
        draft,
        new Set(["old@example.com"]),
        new Set(["+66810000000"]),
      ),
    ).toEqual({
      mobiles: ["+66810000000"],
      deferredChannels: ["email"],
    });
  });

  it("keeps an empty verified channel payload so an intentional removal persists", () => {
    const draft = emptyWithdrawUserEditDraft();

    expect(
      buildWithdrawUserContactSavePlan(
        draft,
        new Set(["old@example.com"]),
        new Set(),
      ),
    ).toEqual({
      emails: [],
      mobiles: [],
      deferredChannels: [],
    });
  });

  it("includes a newly verified email", () => {
    const draft = emptyWithdrawUserEditDraft();
    draft.emailRows = [
      { ...createContactRow("new@example.com"), otpVerified: true },
    ];

    expect(
      buildWithdrawUserContactSavePlan(draft, new Set(), new Set()),
    ).toEqual({
      emails: ["new@example.com"],
      mobiles: [],
      deferredChannels: [],
    });
  });
});

describe("usernameForSave (#5314)", () => {
  it("given the box still holds the starting username > then nothing is sent", () => {
    expect(usernameForSave("somchai.p", "somchai.p")).toBeUndefined();
    expect(usernameForSave(" somchai.p ", "somchai.p ")).toBeUndefined();
  });

  it("given an empty or blank box > then nothing is sent, so the username stays", () => {
    expect(usernameForSave("somchai.p", "")).toBeUndefined();
    expect(usernameForSave("somchai.p", "   ")).toBeUndefined();
    expect(usernameForSave("", "")).toBeUndefined();
  });

  it("given a new username > then it is sent trimmed", () => {
    expect(usernameForSave("somchai.p", " somchai.j ")).toBe("somchai.j");
    expect(usernameForSave("", "somchai.j")).toBe("somchai.j");
  });
});

describe("profileFieldForSave (#5361)", () => {
  it("given the box still holds the value it opened with > then nothing is sent", () => {
    expect(profileFieldForSave("Male", "Male")).toBeUndefined();
    expect(profileFieldForSave("1994-12-04", "1994-12-04")).toBeUndefined();
    expect(profileFieldForSave("", "")).toBeUndefined();
  });

  it("given a new value > then it is sent", () => {
    expect(profileFieldForSave("Male", "Female")).toBe("Female");
    expect(profileFieldForSave("", "1994-05-12")).toBe("1994-05-12");
  });

  it("given an emptied box > then the empty value is sent, which clears it", () => {
    expect(profileFieldForSave("Male", "")).toBe("");
    expect(profileFieldForSave("1994-05-12", "")).toBe("");
  });
});

describe("genderSelectStart (#5361)", () => {
  it("given a stored gender an option spells in another case > then that option", () => {
    expect(genderSelectStart("male")).toBe("Male");
    expect(genderSelectStart(" FEMALE ")).toBe("Female");
    expect(genderSelectStart("lgbtqia+")).toBe("LGBTQIA+");
    expect(genderSelectStart("Prefer not to say")).toBe("Prefer not to say");
  });

  it("given a stored gender no option matches > then the stored value", () => {
    expect(genderSelectStart("unspecified")).toBe("unspecified");
  });

  it("given no gender > then empty", () => {
    expect(genderSelectStart(undefined)).toBe("");
    expect(genderSelectStart(null)).toBe("");
    expect(genderSelectStart("  ")).toBe("");
  });
});

describe("genderSelectOptions (#5361)", () => {
  const plain = ["Male", "Female", "LGBTQIA+", "Prefer not to say"];

  it("given a start an option spells, or none > then the four options", () => {
    expect(genderSelectOptions("Male").map((o) => o.value)).toEqual(plain);
    expect(genderSelectOptions("").map((o) => o.value)).toEqual(plain);
  });

  it("given a start no option matches > then it comes first, as Current", () => {
    const options = genderSelectOptions("unspecified");
    expect(options[0]).toEqual({
      value: "unspecified",
      label: "Current: unspecified",
    });
    expect(options.slice(1).map((o) => o.value)).toEqual(plain);
  });
});
