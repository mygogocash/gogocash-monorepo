import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  COLOR_MEANINGS,
  ROLE_CLASSES,
  STATUS_TAG_COLORS,
} from "../../scripts/design-set.mjs";
import {
  ADMIN_STATUS_TAG_COLORS,
  ADMIN_TEXT_COLORS,
  ADMIN_TEXT_ROLES,
} from "./adminDesignSet";

const adminRoot = resolve(__dirname, "../..");
const scriptPath = resolve(adminRoot, "scripts/check-design-set.mjs");

function runGate(...args: string[]) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: adminRoot,
    encoding: "utf8",
  });
}

function fixture(name: string) {
  return resolve(adminRoot, "lint-fixtures/design-set", name);
}

describe("check-design-set", () => {
  it("given text already on the set > then the gate stays silent", () => {
    const run = runGate(fixture("on-set.tsx"));
    expect(run.stderr, run.stderr).not.toContain("outside the design set");
    expect(run.status).toBe(0);
  });

  it("given an off-set size > then it is named and a role is offered", () => {
    const out = runGate(fixture("off-set.tsx")).stderr;
    expect(out).toContain("SIZE[text-sm]");
    expect(out).toContain("text-head-sm");
    expect(out).toContain("SIZE[text-[13px]]");
  });

  it("given an off-set colour > then it is named and the nearest is offered", () => {
    const out = runGate(fixture("off-set.tsx")).stderr;
    expect(out).toContain("COLOR[text-gray-500]");
    expect(out).toContain("text-gray-600");
    expect(out).toContain("COLOR[text-error-600]");
  });

  it("given an `!important` class > then the `!` does not hide it", () => {
    // Both syntaxes compile and ship in this admin today, so a gate blind to
    // `!` is a one-character bypass for every rule it has.
    const out = runGate(fixture("off-set.tsx")).stderr;
    expect(out).toContain("SIZE[!text-2xl]");
    expect(out).toContain("SIZE[text-3xl!]");
    // Variants are stripped from the token, as they always were; the
    // important marker is not, because it is part of the class you wrote.
    expect(out).toContain("SIZE[!text-5xl]");
    expect(out).toContain("COLOR[!text-purple-500]");
  });

  it("given a modifier on a class > then it is still judged for what it is", () => {
    const out = runGate(fixture("off-set.tsx")).stderr;
    // An off-set size with its own leading is a SIZE finding, not a colour one.
    expect(out).toContain("SIZE[text-6xl/10]");
    expect(out).toContain("COLOR[text-gray-500/[0.5]]");
  });

  it("given an arbitrary value > then it is off the set whatever is in the brackets", () => {
    const out = runGate(fixture("off-set.tsx")).stderr;
    expect(out).toContain("COLOR[text-[#ff0000]]");
    expect(out).toContain("COLOR[text-[var(--anything)]]");
    expect(out).toContain("COLOR[text-[color:var(--x)]]");
    expect(out).toContain("SIZE[text-[13pt]]");
    expect(out).toContain("SIZE[text-[length:14px]]");
  });

  it("given a `design-ok:` comment > then that line is let through", () => {
    const out = runGate(fixture("off-set.tsx")).stderr;
    expect(out).not.toContain("text-9xl");
  });

  it("given a class name only mentioned in prose > then it is not a finding", () => {
    const out = runGate(fixture("off-set.tsx")).stderr;
    expect(out).not.toContain("text-7xl");
  });

  it("given the whole tree > then it passes on the recorded baseline", () => {
    const run = runGate();
    expect(run.stderr, run.stderr).toBe("");
    expect(run.status).toBe(0);
  });
});

describe("check-design-set, redesign folder", () => {
  // The fixtures sit under `lint-fixtures/design-set/src/redesign/` so their
  // path contains `/src/redesign/`, which is what the gate keys on.

  it("given guide tokens inside src/redesign > then the gate stays silent", () => {
    const run = runGate(fixture("src/redesign/on-guide.tsx"));
    expect(run.stderr, run.stderr).not.toContain("outside the design set");
    expect(run.status).toBe(0);
  });

  it("given an owner-set size inside src/redesign > then it is named and a guide size is offered", () => {
    const out = runGate(fixture("src/redesign/off-guide.tsx")).stderr;
    expect(out).toContain("SIZE[text-head-sm]");
    expect(out).toContain("SIZE[text-sm]");
    expect(out).toContain("SIZE[text-[13px]]");
    expect(out).toContain("use a guide size (text-ggc-*)");
  });

  it("given an owner-set colour inside src/redesign > then it is named and a guide colour is offered", () => {
    const out = runGate(fixture("src/redesign/off-guide.tsx")).stderr;
    expect(out).toContain("COLOR[text-gray-600]");
    expect(out).toContain("COLOR[text-white]");
    expect(out).toContain("COLOR[text-[#00805f]]");
    expect(out).toContain("use a guide colour (text-ggc-*)");
  });

  it("given a guide token beside an owner-set one inside src/redesign > then only the owner's is reported", () => {
    const out = runGate(fixture("src/redesign/off-guide.tsx")).stderr;
    expect(out).not.toContain("[text-ggc-body]");
    expect(out).not.toContain("[text-ggc-ink]");
  });

  it("given a guide token outside src/redesign > then it is still a finding", () => {
    const out = runGate(fixture("guide-outside-redesign.tsx")).stderr;
    expect(out).toContain("[text-ggc-body]");
    expect(out).toContain("COLOR[text-ggc-ink]");
  });
});

describe("design set, one source of truth", () => {
  it("given the linter's copy > then it matches the file developers read", () => {
    expect(Object.keys(ROLE_CLASSES).sort()).toEqual(
      Object.values(ADMIN_TEXT_ROLES)
        .map((r) => r.className)
        .sort(),
    );
    const linterRoles = ROLE_CLASSES as Record<string, number>;
    for (const role of Object.values(ADMIN_TEXT_ROLES)) {
      expect(linterRoles[role.className], role.className).toBe(role.px);
    }
    expect(COLOR_MEANINGS).toEqual(ADMIN_TEXT_COLORS);
    expect([...STATUS_TAG_COLORS]).toEqual([...ADMIN_STATUS_TAG_COLORS]);
  });
});
