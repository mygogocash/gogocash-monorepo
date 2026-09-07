import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { ADMIN_TEXT_ROLES } from "./adminDesignSet";

/**
 * Declaring a `--text-*` token is not the same as having a working class. A
 * token can be present and the utility still not exist, and an admin screen
 * would then carry a class name that paints nothing — the exact failure that
 * put a broken rule in the stylesheet earlier in this work.
 *
 * So this compiles the real stylesheet and reads back what Tailwind emitted.
 * It also guards the one collision this naming invites: `text-head-lg-desc`
 * must be its own size, not `text-head-lg` with a stray suffix.
 */
describe("admin text roles, as compiled CSS", () => {
  const adminRoot = resolve(__dirname, "../..");
  const roles = Object.values(ADMIN_TEXT_ROLES);

  const css = (() => {
    const dir = mkdtempSync(join(tmpdir(), "admin-design-set-"));
    const probe = join(dir, "probe.html");
    const out = join(dir, "out.css");
    writeFileSync(
      probe,
      `<div class="${roles.map((r) => r.className).join(" ")}"></div>`,
    );
    execFileSync(
      "npx",
      [
        "@tailwindcss/cli",
        "-i",
        "src/app/globals.css",
        "-o",
        out,
        "--content",
        probe,
      ],
      { cwd: adminRoot, stdio: "ignore" },
    );
    return readFileSync(out, "utf8");
  })();

  it.each(roles.map((r) => [r.className, r.px, r.lineHeight] as const))(
    "given %s > then it really paints %ipx",
    (className, px, lineHeight) => {
      const rule = new RegExp(
        `\\.${className.replace(/-/g, "\\-")}\\s*\\{([^}]*)\\}`,
      ).exec(css);

      expect(rule, `${className} produced no CSS rule`).not.toBeNull();
      expect(rule?.[1]).toContain(`var(--text-${className.slice(5)})`);
      expect(css).toContain(`--text-${className.slice(5)}: ${px}px;`);
      expect(css).toContain(
        `--text-${className.slice(5)}--line-height: ${lineHeight}px;`,
      );
    },
  );

  it("given the two roles that share a prefix > then each keeps its own size", () => {
    const sizeOf = (className: string) =>
      new RegExp(`\\.${className.replace(/-/g, "\\-")}\\s*\\{([^}]*)\\}`)
        .exec(css)?.[1]
        .match(/font-size:\s*var\((--text-[a-z-]+)\)/)?.[1];

    expect(sizeOf("text-head-lg")).toBe("--text-head-lg");
    expect(sizeOf("text-head-lg-desc")).toBe("--text-head-lg-desc");
  });
}, 60_000);
