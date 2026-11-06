import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ADMIN_V2_PARTNER_CURRENCY_NOT_HELD_CODE,
  ADMIN_V2_PARTNER_CURRENCY_NOT_HELD_MESSAGE,
  adminV2PartnerCurrencyAcceptPath,
  checkAdminV2PartnerCurrencyAccept,
} from "@gogocash/contracts";
import { mockOffers } from "@/app/api/mock/data";
import { handleMockApiRequest } from "@/lib/mockApiCore";

/**
 * #5438 slice 3: the mock answers PATCH /admin/offer/:id/partner-currency by
 * the contract rule the API applies (`checkAdminV2PartnerCurrencyAccept`), in
 * the API's envelope: 200 with the program saved in the new currency, 409
 * with the code when the program holds no such currency, 400 for a cap not
 * typed again, and Super Admin only, as `@Roles('superadmin')` with no
 * permission.
 */

type MockOffer = (typeof mockOffers)[number] & Record<string, unknown>;

const HELD = { currency: "VND", kept: "THB", since: "2026-11-05T05:00:00Z" };
let target: MockOffer;
let saved: Record<string, unknown>;

function call(body: unknown, role = "super_admin") {
  return handleMockApiRequest({
    method: "PATCH",
    path: adminV2PartnerCurrencyAcceptPath(String(target._id))
      .slice(1)
      .split("/"),
    searchParams: new URLSearchParams(),
    body,
    role,
  });
}

beforeEach(() => {
  target = mockOffers[0] as MockOffer;
  saved = { ...target };
  Object.assign(target, {
    currency: "THB",
    max_cap: 500,
    upsize_max_cap: 300,
    partner_currency_held: HELD,
  });
});

afterEach(() => {
  for (const key of Object.keys(target)) delete target[key];
  Object.assign(target, saved);
});

describe("PATCH /admin/offer/:id/partner-currency mock matches the contract (#5438 slice 3)", () => {
  it("saves the held currency and the caps typed again, and clears the record", async () => {
    const body = { currency: "vnd", max_cap: 15, upsize_max_cap: 0 };
    expect(
      checkAdminV2PartnerCurrencyAccept({
        program: target,
        body,
        guardOn: true,
      }),
    ).toMatchObject({ ok: true });

    const answer = await call(body);

    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({
      currency: "VND",
      max_cap: 15,
      upsize_max_cap: 0,
    });
    expect(target).not.toHaveProperty("partner_currency_held");
  });

  it("answers the contract's 409 with its code for another currency, and changes nothing", async () => {
    const answer = await call({
      currency: "USD",
      max_cap: 15,
      upsize_max_cap: 9,
    });

    expect(answer.status).toBe(409);
    expect(answer.body).toEqual({
      statusCode: 409,
      code: ADMIN_V2_PARTNER_CURRENCY_NOT_HELD_CODE,
      message: ADMIN_V2_PARTNER_CURRENCY_NOT_HELD_MESSAGE,
    });
    expect(target).toMatchObject({ currency: "THB", max_cap: 500 });
  });

  it("answers the contract's 400 for a cap the program has that was not typed again", async () => {
    const body = { currency: "VND", max_cap: 15 };
    const check = checkAdminV2PartnerCurrencyAccept({
      program: target,
      body,
      guardOn: true,
    });

    const answer = await call(body);

    expect(answer.status).toBe(400);
    expect(answer.body).toEqual({
      statusCode: 400,
      message: check.ok ? "" : check.message,
    });
    expect(target).toMatchObject({ currency: "THB", upsize_max_cap: 300 });
  });

  it.each(["viewer", "accountant", "editor", "admin"])(
    "refuses a %s, as the API's Super Admin floor does",
    async (role) => {
      const answer = await call(
        { currency: "VND", max_cap: 15, upsize_max_cap: 9 },
        role,
      );

      expect(answer.status).toBe(403);
      expect(target).toMatchObject({ currency: "THB" });
    },
  );
});
