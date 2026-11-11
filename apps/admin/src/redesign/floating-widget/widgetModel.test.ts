import { describe, expect, it } from "vitest";

import { FIXTURE_DRAFT } from "./widgetFixtures";
import {
  opensLabel,
  prioritiesFromOrder,
  widgetStatusForItem,
  withOrderPriorities,
} from "./widgetModel";

describe("floating widget model", () => {
  it("maps status words Showing / Starts later / Switched off", () => {
    expect(
      widgetStatusForItem(
        FIXTURE_DRAFT,
        "Asia/Bangkok",
        Date.parse("2026-05-01"),
      ),
    ).toBe("Showing");
    expect(
      widgetStatusForItem(
        { ...FIXTURE_DRAFT, enabled: false },
        "Asia/Bangkok",
        Date.parse("2026-05-01"),
      ),
    ).toBe("Switched off");
    expect(
      widgetStatusForItem(
        { ...FIXTURE_DRAFT, startsAt: "2026-10-01T00:00" },
        "Asia/Bangkok",
        Date.parse("2026-05-01"),
      ),
    ).toBe("Starts later");
  });

  it("calls an unfinished widget Incomplete, not the quest word Not final", () => {
    expect(
      widgetStatusForItem(
        { ...FIXTURE_DRAFT, startsAt: "" },
        "Asia/Bangkok",
        Date.parse("2026-05-01"),
      ),
    ).toBe("Incomplete");
  });

  it("assigns falling priorities from drag order", () => {
    expect(prioritiesFromOrder(3)).toEqual([100, 99, 98]);
    const ordered = withOrderPriorities([
      { ...FIXTURE_DRAFT, key: "a", priority: "1" },
      { ...FIXTURE_DRAFT, key: "b", priority: "2" },
    ]);
    expect(ordered.map((row) => row.priority)).toEqual(["100", "99"]);
  });

  it("labels where a bubble opens", () => {
    expect(opensLabel(FIXTURE_DRAFT)).toBe("quest");
    expect(
      opensLabel({
        ...FIXTURE_DRAFT,
        linkKind: "external",
        externalUrl: "https://www.gogocash.co",
      }),
    ).toBe("https://www.gogocash.co");
  });
});
