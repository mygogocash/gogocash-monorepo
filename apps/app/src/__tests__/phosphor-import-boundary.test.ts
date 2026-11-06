import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

/*
 * Every icon in the customer app goes through one wrapper, src/theme/icons.tsx
 * (#3353). The wrapper maps each phosphor glyph to the name screens use, sets
 * the shared size, weight and colour defaults, and is the one line to change
 * when a glyph is swapped. A file that pulls the icon library in by itself
 * skips all of that, so this scan reads every code file in apps/app and fails
 * on any import of the library outside the wrapper.
 *
 * The scan reads raw text, comments included, so an import statement written
 * out in a comment counts too. Name the library in prose without the
 * `from "<module>"` form. The icon names both apps share are in
 * docs/design/icon-names.md.
 */

const LIBRARY = "phosphor-react-native";
const WRAPPER = "src/theme/icons.tsx";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(testDir, "../..");

/** .ts .tsx .js .jsx .mjs .cjs .mts .cts, declaration files included. */
const CODE_FILE = /\.[cm]?[jt]sx?$/;
/** Installed packages and tool caches, at any depth. */
const SKIP_ANYWHERE = new Set([".expo", ".git", "node_modules"]);
/** Build output and captured evidence at the app root: never app source. */
const SKIP_AT_ROOT = new Set([
  "android",
  "coverage",
  "dist",
  "evidence",
  "ios",
  "test-results",
  "web-build",
]);

function codeFiles(root: string, dir: string = root): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_ANYWHERE.has(entry.name)) return [];
      if (dir === root && SKIP_AT_ROOT.has(entry.name)) return [];
      return codeFiles(root, full);
    }
    return entry.isFile() && CODE_FILE.test(entry.name) ? [full] : [];
  });
}

type PhosphorImport = {
  /** Path from the scanned root, with forward slashes. */
  readonly file: string;
  /** 1-based line of the module name. */
  readonly line: number;
  readonly specifier: string;
};

/** A quoted module name; the closing quote must match the opening one. */
const SPECIFIER = String.raw`(["'\x60])([^"'\x60\n]+)\1`;
const IMPORT_FORMS: readonly RegExp[] = [
  // import x from, import type x from, export x from, export * from
  new RegExp(String.raw`\bfrom\s*${SPECIFIER}`, "g"),
  // import "x" (side effect only)
  new RegExp(String.raw`\bimport\s*${SPECIFIER}`, "g"),
  // import("x"), require("x"), vi.importActual("x"), jest.requireActual("x")
  new RegExp(String.raw`\b(?:import|require|importActual|requireActual)\s*\(\s*${SPECIFIER}`, "g"),
];
/** The package itself, any path inside it, or a relative path into node_modules/<package>. */
const LIBRARY_SPECIFIER = new RegExp(
  String.raw`^(?:(?:.*/)?node_modules/)?${LIBRARY}(?:/|$)`,
);

/** Returns every phosphor import under `root`, the wrapper's own included. */
function phosphorImports(root: string): PhosphorImport[] {
  return codeFiles(root).flatMap((full) => {
    const text = fs.readFileSync(full, "utf8");
    const file = path.relative(root, full).split(path.sep).join("/");
    return IMPORT_FORMS.flatMap((form) =>
      [...text.matchAll(form)]
        .filter((match) => LIBRARY_SPECIFIER.test(match[2]))
        .map((match) => {
          const at = (match.index ?? 0) + match[0].lastIndexOf(match[2]);
          return {
            file,
            line: text.slice(0, at).split("\n").length,
            specifier: match[2],
          };
        }),
    );
  });
}

/** The imports that break the rule: everything outside the wrapper. */
function outsideWrapper(imports: readonly PhosphorImport[]): string[] {
  return imports
    .filter(({ file }) => file !== WRAPPER)
    .map(({ file, line, specifier }) => `${file}:${line} imports ${specifier}`);
}

describe("phosphor import boundary (#3353)", () => {
  it("no file in apps/app imports the icon library outside src/theme/icons.tsx", () => {
    expect(
      outsideWrapper(phosphorImports(appRoot)),
      `Import icons from "@mobile/theme/icons". If a glyph is missing, add it to the wrapper's map in ${WRAPPER}.`,
    ).toEqual([]);
  });

  it("the scan reaches every code folder of the app and sees the wrapper's own imports", () => {
    const scanned = new Set(
      codeFiles(appRoot).map((full) => path.relative(appRoot, full).split(path.sep).join("/")),
    );
    for (const folder of ["src/", "app/", "plugins/", "scripts/", "e2e/", "modules/"]) {
      expect([...scanned].some((file) => file.startsWith(folder)), folder).toBe(true);
    }
    expect(scanned.has("app.config.js")).toBe(true);
    expect(scanned.has("vitest.render.config.ts")).toBe(true);
    expect(scanned.has(WRAPPER)).toBe(true);

    // The wrapper imports dozens of glyphs; a scan that finds none of them
    // would pass the first test without reading anything.
    const wrapperImports = phosphorImports(appRoot).filter(({ file }) => file === WRAPPER);
    expect(wrapperImports.length).toBeGreaterThan(50);
    expect(wrapperImports.map(({ specifier }) => specifier)).toContain(LIBRARY);
    expect(wrapperImports.map(({ specifier }) => specifier)).toContain(
      `${LIBRARY}/src/icons/Wallet`,
    );
  });

  describe("with a throwaway app folder", () => {
    const tempRoots: string[] = [];

    afterAll(() => {
      for (const root of tempRoots) fs.rmSync(root, { force: true, recursive: true });
    });

    /** Writes `files` (path -> text) under a fresh folder and returns the folder. */
    function appFolder(files: Readonly<Record<string, string>>): string {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "phosphor-guard-"));
      tempRoots.push(root);
      for (const [name, text] of Object.entries(files)) {
        const full = path.join(root, name);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, text);
      }
      return root;
    }

    it("a file that imports the library directly fails the guard, in every import form", () => {
      const root = appFolder({
        // The wrapper may import it; that is its job.
        [WRAPPER]: `import { Wallet } from "${LIBRARY}/src/icons/Wallet";\n`,
        "src/screens/Named.tsx": `import { Bell } from "${LIBRARY}";\n`,
        "src/screens/DeepPath.tsx": `\nimport { Bell } from '${LIBRARY}/src/icons/Bell';\n`,
        "src/screens/TypeOnly.ts": `import type { IconProps } from "${LIBRARY}";\n`,
        "src/screens/ReExport.ts": `export { Bell } from "${LIBRARY}";\nexport * from "${LIBRARY}";\n`,
        "src/screens/SideEffect.ts": `import "${LIBRARY}";\n`,
        "src/screens/Lazy.tsx": `export async function load() {\n  return import("${LIBRARY}");\n}\n`,
        "src/screens/Spaced.tsx": `import {Bell}from"${LIBRARY}";\n`,
        "src/screens/Template.ts": `export const load = () => import(\`${LIBRARY}\`);\n`,
        "app/(tabs)/index.tsx": `import {\n  Bell,\n  Wallet,\n} from "${LIBRARY}";\n`,
        "plugins/legacy.cjs": `const { Bell } = require("${LIBRARY}");\n`,
        "src/__tests__/actual.test.ts": `const real = await vi.importActual("${LIBRARY}");\n`,
        "src/hooks/viaNodeModules.ts": `import x from "../../node_modules/${LIBRARY}/lib/module/index";\n`,
        // Named like the wrapper but not the wrapper.
        "src/components/icons.tsx": `import { Bell } from "${LIBRARY}";\n`,
        "app.config.js": `module.exports = require("${LIBRARY}/package.json");\n`,
      });

      expect(outsideWrapper(phosphorImports(root)).sort()).toEqual(
        [
          `app/(tabs)/index.tsx:4 imports ${LIBRARY}`,
          `app.config.js:1 imports ${LIBRARY}/package.json`,
          `plugins/legacy.cjs:1 imports ${LIBRARY}`,
          `src/__tests__/actual.test.ts:1 imports ${LIBRARY}`,
          `src/components/icons.tsx:1 imports ${LIBRARY}`,
          `src/hooks/viaNodeModules.ts:1 imports ../../node_modules/${LIBRARY}/lib/module/index`,
          `src/screens/DeepPath.tsx:2 imports ${LIBRARY}/src/icons/Bell`,
          `src/screens/Lazy.tsx:2 imports ${LIBRARY}`,
          `src/screens/Named.tsx:1 imports ${LIBRARY}`,
          `src/screens/ReExport.ts:1 imports ${LIBRARY}`,
          `src/screens/ReExport.ts:2 imports ${LIBRARY}`,
          `src/screens/SideEffect.ts:1 imports ${LIBRARY}`,
          `src/screens/Spaced.tsx:1 imports ${LIBRARY}`,
          `src/screens/Template.ts:1 imports ${LIBRARY}`,
          `src/screens/TypeOnly.ts:1 imports ${LIBRARY}`,
        ].sort(),
      );
      // The wrapper's import is found, then allowed.
      expect(phosphorImports(root).map(({ file }) => file)).toContain(WRAPPER);
    });

    it("a mention that is not an import, and code outside the app's source, pass", () => {
      const root = appFolder({
        "src/screens/Prose.tsx": `// Never import ${LIBRARY} here; use the wrapper.\nexport const a = 1;\n`,
        // The render config's alias names the library in a regular expression.
        "vitest.render.config.ts": `export default { alias: [{ find: /^${LIBRARY}(\\/.*)?$/, replacement: "stub" }] };\n`,
        // home-design-parity checks for this text; the quotes do not pair up.
        "src/__tests__/parity.test.ts": `expect(file).not.toContain('from "${LIBRARY}');\n`,
        "src/screens/Similar.tsx": `import x from "${LIBRARY}-extras";\nimport y from "@scope/${LIBRARY}";\n`,
        "src/__tests__/mocked.test.ts": `vi.mock("${LIBRARY}", () => ({}));\n`,
        "src/notes.md": `import { Bell } from "${LIBRARY}";\n`,
        "node_modules/some-lib/index.js": `module.exports = require("${LIBRARY}");\n`,
        "src/vendor/node_modules/x/index.js": `module.exports = require("${LIBRARY}");\n`,
        "dist/_expo/static/js/web/entry.js": `import "${LIBRARY}";\n`,
        "ios/Pods/x.js": `import "${LIBRARY}";\n`,
        "evidence/run/bundle.js": `import "${LIBRARY}";\n`,
      });

      expect(phosphorImports(root)).toEqual([]);
    });
  });
});
