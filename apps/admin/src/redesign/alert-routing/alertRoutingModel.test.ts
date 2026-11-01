import { describe, expect, it } from "vitest";

import {
  alertTitle,
  formatCopiedRoles,
  pageSlice,
  roleWord,
} from "./alertRoutingModel";

describe("alertRoutingModel", () => {
  it("uses board titles for known keys and a readable fallback", () => {
    expect(alertTitle("ops.withdrawal.requested")).toBe("Withdrawal requested");
    expect(alertTitle("ops.daily.report")).toBe("Daily ops report");
    expect(alertTitle("ops.future.brand_new_thing")).toBe("Brand new thing");
  });

  it("names roles in sentence case, including accountant", () => {
    expect(roleWord("superadmin")).toBe("Super admin");
    expect(roleWord("accountant")).toBe("Accountant");
    expect(formatCopiedRoles(["superadmin", "approver", "accountant"])).toBe(
      "Super admin, Approver, Accountant",
    );
    expect(formatCopiedRoles([])).toBe("Team mailbox only");
  });

  it("pages the alert list", () => {
    const rows = Array.from({ length: 12 }, (_, index) => index);
    expect(pageSlice(rows, 1, 10)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(pageSlice(rows, 2, 10)).toEqual([10, 11]);
  });
});
