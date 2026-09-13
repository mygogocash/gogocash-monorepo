import { describe, expect, it } from "vitest";

import type { RegularUser } from "@/types/api";

import {
  isMongoObjectId,
  productAccessUserOptionLabel,
  productAccessUserPrimaryLabel,
  productAccessUserSecondaryLabel,
  resolveProductAccessGrantUserId,
  shouldSearchProductAccessUsers,
} from "./productAccessGrantPicker";

const SAMPLE_ID = "507f1f77bcf86cd799439011";

function user(partial: Partial<RegularUser> & { _id: string }): RegularUser {
  return {
    address: "",
    __v: 0,
    email: "",
    id_crossmint: "",
    id_twitter: "",
    username: "",
    id_firebase: "",
    createdAt: new Date(0),
    updatedAt: new Date(0),
    birthdate: null,
    country: null,
    gender: null,
    ...partial,
  };
}

describe("productAccessGrantPicker helpers", () => {
  it("isMongoObjectId > accepts only 24-hex", () => {
    expect(isMongoObjectId(SAMPLE_ID)).toBe(true);
    expect(isMongoObjectId(` ${SAMPLE_ID} `)).toBe(true);
    expect(isMongoObjectId("user@gogocash.co")).toBe(false);
    expect(isMongoObjectId("507f1f77bcf86cd79943901")).toBe(false);
    expect(isMongoObjectId("")).toBe(false);
  });

  it("shouldSearchProductAccessUsers > needs ≥2 chars or a full ObjectId", () => {
    expect(shouldSearchProductAccessUsers("")).toBe(false);
    expect(shouldSearchProductAccessUsers("a")).toBe(false);
    expect(shouldSearchProductAccessUsers("ab")).toBe(true);
    expect(shouldSearchProductAccessUsers("u@")).toBe(true);
    expect(shouldSearchProductAccessUsers(SAMPLE_ID)).toBe(true);
  });

  it("labels prefer email then username then id", () => {
    expect(
      productAccessUserPrimaryLabel(
        user({ _id: SAMPLE_ID, email: "a@b.co", username: "alice" }),
      ),
    ).toBe("a@b.co");
    expect(
      productAccessUserPrimaryLabel(
        user({ _id: SAMPLE_ID, email: "  ", username: "alice" }),
      ),
    ).toBe("alice");
    expect(productAccessUserPrimaryLabel(user({ _id: SAMPLE_ID }))).toBe(
      SAMPLE_ID,
    );
    expect(
      productAccessUserSecondaryLabel(user({ _id: SAMPLE_ID, market: "TH" })),
    ).toBe(`TH · ${SAMPLE_ID}`);
    expect(
      productAccessUserOptionLabel(user({ _id: SAMPLE_ID, email: "a@b.co" })),
    ).toBe(`a@b.co · ${SAMPLE_ID}`);
  });

  it("resolveProductAccessGrantUserId > selected wins; else ObjectId paste", () => {
    const selected = user({ _id: SAMPLE_ID, email: "a@b.co" });
    expect(resolveProductAccessGrantUserId(selected, "noise")).toBe(SAMPLE_ID);
    expect(resolveProductAccessGrantUserId(null, SAMPLE_ID)).toBe(SAMPLE_ID);
    expect(resolveProductAccessGrantUserId(null, " a@b.co ")).toBeNull();
    expect(resolveProductAccessGrantUserId(null, "")).toBeNull();
  });
});
