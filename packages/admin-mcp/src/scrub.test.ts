import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { scrubPersonalData } from "./scrub.js";

describe("scrubPersonalData", () => {
  it("drops contact, identity, banking, device and credential fields at any depth", () => {
    const { data, removed_fields } = scrubPersonalData({
      data: [
        {
          _id: "u1",
          user_id: "m1",
          name: "Somchai Jaidee",
          email: "somchai@example.com",
          phone_number: "+66812345678",
          bank_name: "KTB",
          account_no: "1234567890",
          national_id: "1100000000000",
          wallet_address: "0xabc",
          ip_address: "1.2.3.4",
          device_id: "d1",
          refresh_token: "t",
          slip_url: "https://x/slip.png",
          amount: 125.5,
          currency: "THB",
          status: "pending",
          nested: { contact: { mobile: "0812345678", note: "call ops@x.co" } },
        },
      ],
      total: 1,
    });
    const row = (data as { data: Array<Record<string, unknown>> }).data[0];
    assert.deepEqual(Object.keys(row).sort(), ["_id", "amount", "currency", "nested", "status", "user_id"]);
    assert.deepEqual(row.nested, { contact: { note: "call [email]" } });
    assert.equal(removed_fields, 12);
  });

  it("keeps offer and brand names, which carry no member markers", () => {
    const { data } = scrubPersonalData({
      data: [{ _id: "o1", name: "Lazada TH", commission: "5%", country: "TH" }],
    });
    assert.deepEqual(data, {
      data: [{ _id: "o1", name: "Lazada TH", commission: "5%", country: "TH" }],
    });
  });

  it("passes scalars and nulls through", () => {
    assert.deepEqual(scrubPersonalData(null).data, null);
    assert.deepEqual(scrubPersonalData(3).data, 3);
    assert.deepEqual(scrubPersonalData("hi a@b.co").data, "hi [email]");
  });

  it("masks every address in text and leaves look-alikes alone", () => {
    assert.equal(
      scrubPersonalData("a.b+c@x.co.th, d@e.io and @team or x@y or z@host.c1").data,
      "[email], [email] and @team or x@y or z@host.c1",
    );
  });

  it("stays fast on long text with no address", () => {
    const long = "a".repeat(200_000);
    const started = performance.now();
    assert.equal(scrubPersonalData(long).data, long);
    assert.equal(scrubPersonalData(`${"a@".repeat(50_000)}b`).data, `${"a@".repeat(50_000)}b`);
    assert.ok(performance.now() - started < 1_000);
  });
});
