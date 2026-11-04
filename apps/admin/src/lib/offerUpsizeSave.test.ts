import { describe, expect, it } from "vitest";
import { appendUpsizePatchFields } from "./offerUpsizeSave";

describe("appendUpsizePatchFields", () => {
  it("given upsize lines and period > then appends multipart fields", () => {
    const fd = new FormData();
    appendUpsizePatchFields(
      fd,
      {
        upsize_start_date: "2026-07-01",
        upsize_end_date: "2026-07-31",
        upsize_start_time: "09:00",
        upsize_end_time: "21:00",
        upsize_all_product_types: false,
        upsize_special_commission: null,
        upsize_max_cap: null,
        upsize_product_types: [
          {
            name: "OPPO Find X9",
            pay_in: "cashback",
            commission_info: "3.5",
          },
        ],
      },
      "THB",
    );

    expect(fd.get("upsize_start_date")).toBe("2026-07-01");
    expect(fd.get("upsize_end_date")).toBe("2026-07-31");
    expect(fd.get("upsize_start_time")).toBe("09:00");
    expect(fd.get("upsize_end_time")).toBe("21:00");
    expect(fd.get("upsize_all_product_types")).toBe("false");
    expect(fd.get("upsize_special_commission")).toBe("");
    expect(fd.get("upsize_max_cap")).toBe("");
    expect(fd.get("upsize_product_types")).toContain("OPPO Find X9");
  });

  it("given null dates and all-product commission > then clears dates and sends commission", () => {
    const fd = new FormData();
    appendUpsizePatchFields(
      fd,
      {
        upsize_start_date: null,
        upsize_end_date: null,
        upsize_start_time: null,
        upsize_end_time: null,
        upsize_all_product_types: true,
        upsize_special_commission: 4.2,
        upsize_max_cap: 1000,
        upsize_product_types: [],
      },
      "THB",
    );

    expect(fd.get("upsize_start_date")).toBe("");
    expect(fd.get("upsize_all_product_types")).toBe("true");
    expect(fd.get("upsize_special_commission")).toBe("4.2");
    expect(fd.get("upsize_max_cap")).toBe("1000");
    expect(fd.get("upsize_product_types")).toBe("[]");
  });

  // #4365, review round 4, finding M1: both upsize saves (the classic program
  // form and the program page) build their body here, so neither can send a
  // positive cap without the currency the admin was shown.
  describe("the upsize Max cap currency (#4365)", () => {
    const event = {
      upsize_start_date: "2026-11-10",
      upsize_end_date: "2026-11-20",
      upsize_start_time: "00:00",
      upsize_end_time: "23:59",
      upsize_all_product_types: true,
      upsize_special_commission: 10,
      upsize_product_types: [],
    };

    it.each([
      [0.01, "USD"],
      [140000, "USD"],
      [500, "THB"],
    ] as const)(
      "given a positive cap of %j > then it sends the cap's currency %s once",
      (cap, currency) => {
        const fd = new FormData();
        appendUpsizePatchFields(
          fd,
          { ...event, upsize_max_cap: cap },
          currency,
        );

        expect(fd.get("upsize_max_cap")).toBe(String(cap));
        expect(fd.getAll("upsize_max_cap_currency")).toEqual([currency]);
      },
    );

    it.each([[null], [0], [-5], [Number.NaN]])(
      "given a cap of %j > then it sends no currency, as clearing a cap needs none",
      (cap) => {
        const fd = new FormData();
        appendUpsizePatchFields(fd, { ...event, upsize_max_cap: cap }, "USD");

        expect(fd.has("upsize_max_cap_currency")).toBe(false);
      },
    );

    // Review round 5, finding L1: the API refuses a positive cap sent with
    // no currency, and it reads the sent text as a number. So the currency
    // goes with every cap it reads as above 0, a cap held as text included
    // (a program read back with a string cap), or that save would be refused.
    it.each([["500"], [" 25 "], ["1e3"]])(
      "given a cap held as the text %j > then it sends the cap and its currency",
      (cap) => {
        const fd = new FormData();
        appendUpsizePatchFields(
          fd,
          { ...event, upsize_max_cap: cap as unknown as number },
          "USD",
        );

        expect(fd.get("upsize_max_cap")).toBe(cap);
        expect(fd.getAll("upsize_max_cap_currency")).toEqual(["USD"]);
      },
    );

    it.each([[""], ["0"], ["abc"]])(
      "given a cap held as the text %j > then it sends no currency, as the API reads no cap above 0",
      (cap) => {
        const fd = new FormData();
        appendUpsizePatchFields(
          fd,
          { ...event, upsize_max_cap: cap as unknown as number },
          "USD",
        );

        expect(fd.has("upsize_max_cap_currency")).toBe(false);
      },
    );
  });
});
