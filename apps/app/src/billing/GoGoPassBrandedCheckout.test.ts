import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

describe("GoGoPassBrandedCheckout copy", () => {
  it("reuses reviewed Thai for Close rather than adding a new English string", () => {
    expect(translateCopy("Close", "th")).toBe("ปิด");
    expect(translateCopy("Best value", "th")).not.toBe("Best value");
    expect(translateCopy("Get ฿490/year", "th")).not.toBe("Get ฿490/year");
    expect(translateCopy("Start for ฿49/month", "th")).not.toBe(
      "Start for ฿49/month",
    );
    expect(translateCopy("฿49/mo", "th")).toBe("฿49/เดือน");
    expect(translateCopy("฿490/yr", "th")).toBe("฿490/ปี");
    expect(translateCopy("Restore purchases", "th")).not.toBe(
      "Restore purchases",
    );
    expect(translateCopy("฿49/mo", "th")).toBe("฿49/เดือน");
    expect(translateCopy("฿490/yr", "th")).toBe("฿490/ปี");
    expect(
      translateCopy(
        "Annual is pre-selected — lowest effective monthly price with the same full membership.",
        "th",
      ),
    ).not.toBe(
      "Annual is pre-selected — lowest effective monthly price with the same full membership.",
    );
  });
});
