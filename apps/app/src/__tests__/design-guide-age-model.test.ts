import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  AGE_WHEEL_START,
  birthDateLabel,
  daysInMonth,
  partsFromDmy,
  partsToDmy,
  wheelPick,
  wheelYears,
  yearLabel,
} from "@mobile/screens/guide/age/ageWheelModel";

/*
 * Age check, design B (owner picked 2026-10-09): the birth date comes from a
 * day / month / year wheel and travels as today's DD-MM-YYYY string, so the
 * age rule and the save stay exactly as they are.
 */
describe("age wheel model", () => {
  it("daysInMonth > given February > then counts leap years", () => {
    expect(daysInMonth(2024, 1)).toBe(29);
    expect(daysInMonth(2023, 1)).toBe(28);
    expect(daysInMonth(1995, 0)).toBe(31);
    expect(daysInMonth(1995, 3)).toBe(30);
  });

  it("partsToDmy > given a picked date > then writes today's DD-MM-YYYY", () => {
    expect(partsToDmy({ day: 18, month: 1, year: 1995 })).toBe("18-02-1995");
    expect(partsFromDmy("18-02-1995")).toEqual({ day: 18, month: 1, year: 1995 });
  });

  it("partsFromDmy > given nothing or a broken date > then null", () => {
    expect(partsFromDmy("")).toBeNull();
    expect(partsFromDmy("31-02-1995")).toBeNull();
  });

  it("the wheel > given nothing picked yet > then opens on 1 January 2000, like today's date box", () => {
    expect(AGE_WHEEL_START).toEqual({ day: 1, month: 0, year: 2000 });
  });

  it("wheelPick > given the 31st and February is picked > then the day drops to the month's last day", () => {
    expect(wheelPick({ day: 31, month: 0, year: 1995 }, { month: 1 })).toEqual({
      day: 28,
      month: 1,
      year: 1995,
    });
    expect(wheelPick({ day: 29, month: 1, year: 2000 }, { year: 2001 })).toEqual({
      day: 28,
      month: 1,
      year: 2001,
    });
  });

  it("wheelYears > given today > then lists the last 100 years up to this year, oldest first", () => {
    const years = wheelYears(new Date(Date.UTC(2026, 9, 9)));
    expect(years[0]).toBe(1926);
    expect(years.at(-1)).toBe(2026);
    expect(years).toHaveLength(101);
  });

  it("yearLabel > given Thai > then the Buddhist year; other languages keep the year", () => {
    expect(yearLabel(1995, "th")).toBe("2538");
    expect(yearLabel(1995, "en")).toBe("1995");
  });

  it("birthDateLabel > given a DD-MM-YYYY date > then reads it in the member's language", () => {
    expect(birthDateLabel("18-02-1995", "th")).toBe("18 กุมภาพันธ์ 2538");
    expect(birthDateLabel("18-02-1995", "en")).toBe("18 February 1995");
    expect(birthDateLabel("", "en")).toBe("");
  });

  it("words > given Thai > the page reads as drawn (wheel heads, empty box, today's words)", () => {
    const thai = (english: string) => translateCopy(english, "th");
    expect(thai("Day")).toBe("วัน");
    expect(thai("Month")).toBe("เดือน");
    expect(thai("Year")).toBe("ปี (พ.ศ.)");
    expect(thai("Day / Month / Year")).toBe("วัน / เดือน / ปี");
    expect(thai("Account")).toBe("บัญชี");
    expect(thai("Age Verification")).toBe("การยืนยันอายุ");
    expect(thai("PDPA protected")).toBe("คุ้มครองตาม PDPA");
    expect(thai("Birth date")).toBe("วันเดือนปีเกิด");
    expect(thai("Verified birth date")).toBe("วันเกิดที่ยืนยันแล้ว");
    expect(thai("Verify")).toBe("ยืนยัน");
    expect(thai("OK")).toBe("ตกลง");
  });
});
