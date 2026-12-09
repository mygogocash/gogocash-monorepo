import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss, { type AcceptedPlugin } from "postcss";
import tailwind from "@tailwindcss/postcss";
import { beforeAll, describe, expect, it } from "vitest";

import { ADMIN_TEXT_ROLES } from "./adminDesignSet";
import { escapeRegExp } from "./securityPrimitives";

/**
 * Declaring a `--text-*` token is not the same as having a working class. A
 * token can be present and the utility still not exist, and an admin screen
 * would then carry a class name that paints nothing — the exact failure that
 * put a broken rule in this stylesheet earlier in this work.
 *
 * So this compiles the real stylesheet and reads back what Tailwind emitted.
 * It also guards the one collision this naming invites: `text-head-lg-desc`
 * must be its own size, not `text-head-lg` with a stray suffix.
 *
 * Compiled through `@tailwindcss/postcss`, which is the plugin the app itself
 * builds with and is in the lockfile. An earlier version shelled out to
 * `npx @tailwindcss/cli`, which is declared nowhere: on any npx cache miss a
 * unit test would have reached the public registry mid-run and resolved
 * whatever version was latest at that moment.
 */
describe("admin text roles, as compiled CSS", () => {
  const adminRoot = resolve(__dirname, "../..");
  const roles = Object.values(ADMIN_TEXT_ROLES);

  let css = "";

  beforeAll(async () => {
    const from = resolve(adminRoot, "src/app/globals.css");
    const source = `${readFileSync(from, "utf8")}\n@source inline("${roles
      .map((r) => r.className)
      .join(" ")}");\n`;

    // The plugin ships a looser type than postcss's own `AcceptedPlugin`;
    // this is the same object Next feeds postcss at build time.
    const plugin = tailwind({
      base: adminRoot,
      optimize: false,
    }) as AcceptedPlugin;

    const result = await postcss([plugin]).process(source, { from });

    css = result.css;
  }, 60_000);

  const ruleFor = (className: string) =>
    new RegExp(`\\.${escapeRegExp(className)}\\s*\\{([^}]*)\\}`).exec(css);

  it.each(roles.map((r) => [r.className, r.px, r.lineHeight] as const))(
    "given %s > then it really paints %ipx",
    (className, px, lineHeight) => {
      const rule = ruleFor(className);
      const token = className.slice("text-".length);

      expect(rule, `${className} produced no CSS rule`).not.toBeNull();
      expect(rule?.[1]).toContain(`var(--text-${token})`);
      expect(css).toContain(`--text-${token}: ${px}px;`);
      expect(css).toContain(`--text-${token}--line-height: ${lineHeight}px;`);
    },
  );

  it("given the two roles that share a prefix > then each keeps its own size", () => {
    const sizeOf = (className: string) =>
      ruleFor(className)?.[1].match(
        /font-size:\s*var\((--text-[a-z-]+)\)/,
      )?.[1];

    expect(sizeOf("text-head-lg")).toBe("--text-head-lg");
    expect(sizeOf("text-head-lg-desc")).toBe("--text-head-lg-desc");
  });
});
