import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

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

  // Without a snippet the swap would take out the single-page line and put nothing back: a
  // `location /` with no try_files, which serves a static export wrongly and fails no build.
  it.each([
    ["no snippet", undefined],
    ["an empty snippet", ""],
    ["a snippet of only whitespace", "\n  \n"],
  ])("then static throws with %s, rather than a config with no routing", (_label, text) => {
    expect(() => renderNginxConf(template, { mode: "static", snippet: text })).toThrow(
      /static mode needs the routing snippet/,
    );
  });

  it("then a mode other than static needs no snippet", () => {
    expect(renderNginxConf(template, { mode: "single" })).toBe(template);
    expect(renderNginxConf(template, {})).toBe(template);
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

  // The failure paths read status and stderr: the output is a config with no label on it, so a
  // refused flag has to exit non-zero and say why, not print the single-page template.
  const runRaw = (script: string, args: string[], mode?: string) =>
    spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      env: { ...process.env, EXPO_WEB_OUTPUT: mode },
    });
  const staticConfig = renderNginxConf(template, { mode: "static", snippet });

  const FORMS: [form: string, flag: (value: string) => string[]][] = [
    ["--mode <value>", (value) => ["--mode", value]],
    ["--mode=<value>", (value) => [`--mode=${value}`]],
  ];

  it.each(FORMS)("then %s reads static and single, whatever EXPO_WEB_OUTPUT says", (_form, flag) => {
    expect(runRaw(renderScript, flag("static"), "single").stdout).toBe(staticConfig);
    expect(runRaw(renderScript, flag("single"), "static").stdout).toBe(template);
  });

  it("then a later --mode overrides an earlier one", () => {
    expect(runRaw(renderScript, ["--mode=single", "--mode", "static"]).stdout).toBe(staticConfig);
  });

  const BAD_FLAGS: [label: string, args: string[], message: RegExp][] = [
    ["a bare --mode", ["--mode"], /--mode needs a value/],
    ["--mode followed by another flag", ["--mode", "--verbose"], /takes static or single, not "--verbose"/],
    ["a misspelt value", ["--mode", "statc"], /takes static or single, not "statc"/],
    ["a misspelt --mode= value", ["--mode=statc"], /takes static or single, not "statc"/],
    ["an empty --mode=", ["--mode="], /takes static or single, not ""/],
    ["a value in the wrong case", ["--mode=STATIC"], /takes static or single, not "STATIC"/],
    ["a bad value after a good one", ["--mode", "static", "--mode", "statc"], /takes static or single, not "statc"/],
  ];

  it.each(BAD_FLAGS)("then %s exits 1 with a message and prints no config", (_label, args, message) => {
    const result = runRaw(renderScript, args, "static");
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(message);
    expect(result.stdout).toBe("");
  });

  describe("when the snippet file is missing or empty", () => {
    // The renderer finds its template and snippet from its own folder, so a copy of it
    // beside the template and a doctored snippet is the real command line on that snippet.
    let dir: string;
    let copy: string;
    const snippetFile = () => path.join(dir, "nginx.static-routes.conf");

    beforeAll(() => {
      dir = mkdtempSync(path.join(tmpdir(), "render-nginx-conf-"));
      mkdirSync(path.join(dir, "scripts"));
      copy = path.join(dir, "scripts", "render-nginx-conf.mjs");
      copyFileSync(renderScript, copy);
      writeFileSync(path.join(dir, "nginx.conf.template"), template);
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it("then the copy, given the real snippet, prints what the original prints", () => {
      writeFileSync(snippetFile(), snippet);
      const result = runRaw(copy, ["--mode", "static"]);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe(staticConfig);
    });

    it("then static exits 1 on an empty snippet file and prints no config", () => {
      writeFileSync(snippetFile(), "");
      const result = runRaw(copy, ["--mode", "static"]);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/static mode needs the routing snippet/);
      expect(result.stdout).toBe("");
    });

    it("then static exits 1 on a missing snippet file and prints no config", () => {
      rmSync(snippetFile(), { force: true });
      const result = runRaw(copy, ["--mode", "static"]);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/ENOENT.*nginx\.static-routes\.conf/);
      expect(result.stdout).toBe("");
    });

    it("then single reads no snippet file at all", () => {
      rmSync(snippetFile(), { force: true });
      const result = runRaw(copy, ["--mode", "single"]);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe(template);
    });
  });
});
