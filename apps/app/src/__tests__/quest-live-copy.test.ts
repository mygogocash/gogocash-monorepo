import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

describe("Quest provisional scoring copy", () => {
  it("ships the active scoring disclosure in English and Thai", () => {
    expect(translateCopy("Provisional Quest points", "en")).toBe(
      "Provisional Quest points",
    );
    expect(translateCopy("Provisional Quest points", "th")).toBe(
      "คะแนนเควสต์ชั่วคราว",
    );
    expect(
      translateCopy(
        "Includes tracked purchases while pending. Rejected, reversed, or corrected purchases may change your points. Withdrawable cashback still requires approval.",
        "th",
      ),
    ).toContain("คะแนนอาจเปลี่ยนแปลง");
    expect(
      translateCopy(
        "Includes tracked purchases while pending. Rejected, reversed, or corrected purchases may change your points. Withdrawable cashback still requires approval.",
        "th",
      ),
    ).toContain("แคชแบ็กที่ถอนได้");
  });
});
