import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { extractTcLiterals } from "../test-support/i18nSource";

/*
 * All services · Edit, drag to reorder (owner, 2026-10-18): the screen-reader moves on
 * each row and what a screen reader hears after a drop read in Thai and Vietnamese.
 */
const servicesRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../screens/guide/services");
const thai = (english: string) => translateCopy(english, "th");
const vietnamese = (english: string) => translateCopy(english, "vi");

describe("All services · reorder words", () => {
  it("words > given Thai > the row moves and the drop announcement read in Thai", () => {
    expect(thai("Move up")).toBe("เลื่อนขึ้น");
    expect(thai("Move down")).toBe("เลื่อนลง");
    expect(translateCopy("{service} moved to position {position}", "th", { position: 3, service: "ช้อป" })).toBe("ย้าย ช้อป ไปไว้ลำดับที่ 3 แล้ว");
  });

  it("words > given Vietnamese > the row moves and the drop announcement read in Vietnamese", () => {
    expect(vietnamese("Move up")).toBe("Di chuyển lên");
    expect(vietnamese("Move down")).toBe("Di chuyển xuống");
    expect(translateCopy("{service} moved to position {position}", "vi", { position: 3, service: "Mua sắm" })).toBe("Đã chuyển Mua sắm đến vị trí 3");
  });

  it("words > given every plain tc() line on the page > each has its Thai and Vietnamese reading", () => {
    const literals = ["ServicesGuide.tsx", "ServicesGuideScreen.tsx"].flatMap((file) =>
      extractTcLiterals(readFileSync(resolve(servicesRoot, file), "utf8")),
    );
    expect(literals).toEqual(expect.arrayContaining(["Move up", "Move down"]));
    expect(literals.filter((english) => thai(english) === english)).toEqual([]);
    expect(literals.filter((english) => vietnamese(english) === english)).toEqual([]);
  });
});
