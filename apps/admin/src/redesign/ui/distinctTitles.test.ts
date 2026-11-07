import { describe, expect, it } from "vitest";

import { distinctTitles } from "./distinctTitles";

type Line = { name: string; index: number };

const title = (rows: Line[]) =>
  distinctTitles(
    rows,
    (row) => row.name,
    (row) => `entry ${row.index + 1}`,
  );

describe("distinctTitles (#5707 S12)", () => {
  it("leaves a title no other row shares as it is", () => {
    const rows = [
      { name: "Zalora", index: 0 },
      { name: "Nike TH", index: 1 },
    ];
    expect(rows.map(title(rows))).toEqual(["Zalora", "Nike TH"]);
  });

  it("adds each row's own suffix to every row whose title repeats, so no two titles are the same", () => {
    const rows = [
      { name: "Zalora", index: 0 },
      { name: "Nike TH", index: 1 },
      { name: "Zalora", index: 2 },
    ];
    const titles = rows.map(title(rows));
    expect(titles).toEqual(["Zalora, entry 1", "Nike TH", "Zalora, entry 3"]);
    expect(new Set(titles).size).toBe(rows.length);
  });

  it("counts only the rows it was given", () => {
    const one = [{ name: "Zalora", index: 2 }];
    expect(title(one)({ name: "Zalora", index: 2 })).toBe("Zalora");
  });
});
