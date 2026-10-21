import { describe, expect, it } from "vitest";
import { cutMoney2, cutMoneyToMinor, sumMoneyLines } from "@gogocash/contracts";

/*
 * #3106 — the app runs the same money helper as the API and admin
 * (`@gogocash/contracts`), so a figure cannot be cut one way on the server and
 * another on the phone.
 */
describe("cutMoney2 (shared with the API and admin)", () => {
  it("cuts to 2 decimals and never rounds", () => {
    expect(cutMoney2(97.87000000000012)).toBe(97.87);
    expect(cutMoney2(24.958)).toBe(24.95);
    expect(cutMoney2(0.099)).toBe(0.09);
  });

  it("does not lose a satang to float noise", () => {
    expect(cutMoney2(0.1 + 0.2)).toBe(0.3);
    expect(cutMoney2(6.37)).toBe(6.37);
    expect(cutMoneyToMinor(1.15)).toBe(115);
  });

  it("adds already-cut lines in whole satang", () => {
    expect(sumMoneyLines([0.1, 0.2])).toBe(0.3);
    expect(sumMoneyLines([24.95, 97.87])).toBe(122.82);
  });
});
