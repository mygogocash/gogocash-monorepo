import { describe, expect, it, vi } from "vitest";

import { runMutants } from "./mutationRunner";

describe("runMutants", () => {
  it("reports an always-pass mutant as surviving and a real one as killed", async () => {
    const box = {
      cut: (amount: number) => Math.trunc(amount),
    };

    const report = await runMutants({
      mutants: [
        {
          name: "always-pass",
          apply: () => {
            const spy = vi.spyOn(box, "cut");
            return () => spy.mockRestore();
          },
        },
        {
          name: "rounds instead of cuts",
          apply: () => {
            const spy = vi
              .spyOn(box, "cut")
              .mockImplementation((amount: number) => Math.round(amount));
            return () => spy.mockRestore();
          },
        },
      ],
      assert: () => {
        expect(box.cut(1.9)).toBe(1);
      },
    });

    expect(report.survived).toEqual(["always-pass"]);
    expect(report.killed).toEqual(["rounds instead of cuts"]);
    expect(box.cut(1.9)).toBe(1);
  });
});
