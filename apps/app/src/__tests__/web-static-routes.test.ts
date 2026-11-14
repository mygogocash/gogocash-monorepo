import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { pinnedScriptHashes } from "../../scripts/finalize-static-routes.mjs";
import { renderNginxConf } from "../../scripts/render-nginx-conf.mjs";

/*
 * #4020 slice 3, Part 1: nginx routing for the static export is a snippet
 * (nginx.static-routes.conf) that scripts/render-nginx-conf.mjs swaps in for the
 * single-page `try_files` line of nginx.conf.template. These tests pin the swap.
 * What nginx then does with the routes is proved on a real nginx by
 * scripts/check-static-routes.mjs (npm run check:static-routes).
 */
const appRoot = path.resolve(__dirname, "../..");
const renderScript = path.join(appRoot, "scripts/render-nginx-conf.mjs");
const template = readFileSync(path.join(appRoot, "nginx.conf.template"), "utf8");
const snippet = readFileSync(path.join(appRoot, "nginx.static-routes.conf"), "utf8");

// Typed out here, not imported, so a change to the renderer's own copy of the
// line cannot move the test with it.
const SINGLE_PAGE_LINE = "        try_files $uri $uri/ $uri.html /index.html;";

// Same rule as EXPO_WEB_OUTPUT in app.config.js and export:web: only the exact
// word "static" turns the static export on, so config and export never disagree.
const OTHER_MODES: [label: string, value: string | undefined][] = [
  ["unset", undefined],
  ["empty", ""],
  ['"single"', "single"],
  ['"STATIC" (only the exact word turns it on)', "STATIC"],
];

describe("renderNginxConf > given the mode", () => {
  it.each(OTHER_MODES)("then %s returns the template byte for byte", (_label, mode) => {
    expect(renderNginxConf(template, { mode, snippet })).toBe(template);
  });

  it("then a mode other than static never looks for the line", () => {
    const noLine = template.replace(SINGLE_PAGE_LINE, "        try_files $uri /index.html;");
    expect(noLine).not.toBe(template);
    expect(renderNginxConf(noLine, { mode: "single", snippet })).toBe(noLine);
  });

  it("then static swaps the snippet in for the single-page try_files line and changes nothing else", () => {
    const lines = template.split("\n");
    const at = lines.indexOf(SINGLE_PAGE_LINE);
    expect(at).toBeGreaterThan(-1);
    const snippetLines = snippet.replace(/\n$/, "").split("\n");
    const expected = [...lines.slice(0, at), ...snippetLines, ...lines.slice(at + 1)].join("\n");

    const rendered = renderNginxConf(template, { mode: "static", snippet });

    expect(rendered).toBe(expected);
    expect(rendered).not.toContain(SINGLE_PAGE_LINE);
    expect(rendered.split("\n")).toHaveLength(lines.length - 1 + snippetLines.length);
  });

  it("then static inserts the snippet as plain text, whatever `$` patterns it holds", () => {
    const text = '        return 200 "$& $\' $$ $1";\n';
    const rendered = renderNginxConf(template, { mode: "static", snippet: text });
    expect(rendered).toContain(text.trimEnd());
  });

  it("then static throws when the template has no single-page try_files line", () => {
    const noLine = template.replace(SINGLE_PAGE_LINE, "        try_files $uri /index.html;");
    expect(noLine).not.toBe(template);
    expect(() => renderNginxConf(noLine, { mode: "static", snippet })).toThrow(
      /expected one .*try_files.* found 0\./,
    );
  });

  it("then static throws when the line is there twice, rather than swapping one", () => {
    const twice = `${template}\n${SINGLE_PAGE_LINE}\n`;
    expect(() => renderNginxConf(twice, { mode: "static", snippet })).toThrow(
      /expected one .*try_files.* found 2\./,
    );
  });

  it("then static leaves the one Content-Security-Policy finalize-static-routes reads in location /", () => {
    const rendered = renderNginxConf(template, { mode: "static", snippet });
    const pinned = pinnedScriptHashes(rendered);
    expect(pinned.size).toBeGreaterThan(0);
    expect(pinned).toEqual(pinnedScriptHashes(template));
  });
});

describe("render-nginx-conf.mjs > given the command line", () => {
  const run = (args: string[], mode?: string) =>
    execFileSync(process.execPath, [renderScript, ...args], {
      encoding: "utf8",
      env: { ...process.env, EXPO_WEB_OUTPUT: mode },
    });

  it("then --mode static prints the static config and --mode single the template", () => {
    expect(run(["--mode", "static"])).toBe(renderNginxConf(template, { mode: "static", snippet }));
    expect(run(["--mode", "single"], "static")).toBe(template);
  });

  it("then no flag follows EXPO_WEB_OUTPUT, as export:web does", () => {
    expect(run([], "static")).toBe(renderNginxConf(template, { mode: "static", snippet }));
    expect(run([])).toBe(template);
  });
});
