// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import tsParser from "@typescript-eslint/parser";
import { Linter, type ESLint } from "eslint";
import reactHooks from "eslint-plugin-react-hooks";
import { describe, expect, it } from "vitest";

/**
 * #5812 review round 1, H1: eight redesign lists read `pageSize` inside a
 * `useMemo` whose dependency list left it out, so "Show" did nothing on page 1
 * (picking a size there resets the page to the page it is already on, so the
 * memo never re-ran) and Show 50 hid rows 26 to 50.
 *
 * `react-hooks/exhaustive-deps` finds that class, but `lint:react-contract`
 * cannot switch the whole rule on yet: about 30 older redesign memos depend on
 * a `data ?? []` fallback, a re-render cost the rule also reports. This guard
 * runs the same rule over every redesign source file and fails only on a
 * missing dependency, the kind that draws stale rows.
 *
 * A query key that leaves out a value its `queryFn` sends (Tracking links and
 * Tracking liveness left out `pageSize`) is outside this rule; each paged
 * list's "Show on page 1" test pins that.
 */
const REDESIGN = resolve(process.cwd(), "src/redesign");

function sources(dir = REDESIGN): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) {
      return [];
    }
    return [path];
  });
}

const CONFIG: Linter.Config[] = [
  {
    files: ["**/*.ts", "**/*.tsx"],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: "latest",
        sourceType: "module",
        ecmaFeatures: { jsx: true },
      },
    },
    // Only the rules: the plugin's own `configs` do not fit ESLint's Plugin
    // type, and this guard needs none of them.
    plugins: {
      "react-hooks": { rules: reactHooks.rules } as unknown as ESLint.Plugin,
    },
    linterOptions: { reportUnusedDisableDirectives: "off" },
    rules: { "react-hooks/exhaustive-deps": "error" },
  },
];

describe("redesign hook dependencies (#5812 review, H1)", () => {
  it("leaves no value out of a hook's dependency list", () => {
    const linter = new Linter({ configType: "flat" });
    const missing = sources().flatMap((path) =>
      linter
        .verify(readFileSync(path, "utf8"), CONFIG, { filename: path })
        .filter(
          (message) =>
            message.ruleId === "react-hooks/exhaustive-deps" &&
            /missing dependenc/.test(message.message),
        )
        .map(
          (message) =>
            `${relative(REDESIGN, path)}:${message.line} ${message.message}`,
        ),
    );
    expect(missing).toEqual([]);
  }, 120_000);
});
