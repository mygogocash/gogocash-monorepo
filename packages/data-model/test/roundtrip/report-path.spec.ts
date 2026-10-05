import { describe, expect, it } from "vitest";

import type { Contract } from "../../../db/src/contract.ts";
import {
  declaredNamesOf,
  reportPath,
  UNDECLARED_SEGMENT,
} from "../../src/roundtrip/report-path.ts";
import { loadContract } from "../property/generators.ts";

const U = UNDECLARED_SEGMENT;
const cashbacks = declaredNamesOf(loadContract("usermycashbacks"))!;

describe("reportPath", () => {
  it.each([
    ["", ""],
    ["email", "email"],
    ["email~2", "email~2"],
    ["balance[3].amount", "balance[3].amount"],
    ["balance[3]", "balance[3]"],
    ["metadata.firstTimeBonusAmount", "metadata.firstTimeBonusAmount"],
    // Declared, but not under this parent.
    ["amount", U],
    ["metadata.amount", `metadata.${U}`],
    // Undeclared, and everything below it.
    ["handle_somchai", U],
    ["handle_somchai[0].amount", `${U}[0].${U}`],
    ["followers.balance", `${U}.${U}`],
    // Relation v1's own token for a value-like name is not a declared name.
    ["<key:4>", U],
    ["metadata.<key:2>", `metadata.${U}`],
    // A segment the grammar does not read is never printed.
    ["balance[x].amount", `${U}.${U}`],
    ["email.", `email.${U}`],
  ])("prints %s as %s", (path, expected) => {
    expect(reportPath(cashbacks, path)).toBe(expected);
  });

  it("keeps nested array positions and declared names below them", () => {
    const contract = {
      paths: [
        { segments: ["grid"], declared_types: ["array"] },
        { segments: ["grid", "*", "*", "cell"], declared_types: ["int"] },
      ],
    } as unknown as Contract;
    const grid = declaredNamesOf(contract)!;
    expect(reportPath(grid, "grid[1][2].cell")).toBe("grid[1][2].cell");
    expect(reportPath(grid, "grid[1].cell")).toBe(`grid[1].${U}`);
  });

  it("has nothing to declare for a contract with no paths", () => {
    expect(declaredNamesOf({ paths: [] } as unknown as Contract)).toBeNull();
  });
});
