import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { checkWebChunks } from "../../scripts/check-web-chunks.mjs";

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const workspaceRoot = path.resolve(mobileRoot, "../..");

/*
 * #4148: every page of the member web app first downloaded one `__common-*.js`
 * (1,294 KB with Brotli on production). Expo's granular chunking splits it per
 * route, and Expo falls back to the single file without a warning, so the
 * config, the toolchain and the export are each pinned here.
 */

function resolvedExperiments(): Record<string, unknown> {
  // Expo's own config loader, as `expo export` reads the config.
  const script = [
    'const { getConfig } = require("expo/config");',
    "const { exp } = getConfig(process.cwd(), { skipSDKVersionRequirement: true });",
    'process.stdout.write("\\n" + JSON.stringify(exp.experiments ?? {}));',
  ].join("");
  const output = execFileSync(process.execPath, ["-e", script], {
    cwd: mobileRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  return JSON.parse(output.trim().split("\n").at(-1) ?? "{}") as Record<string, unknown>;
}

describe("app.config.js > given the web export", () => {
  it("then Expo resolves granular chunking", () => {
    expect(resolvedExperiments().chunking).toEqual({ mode: "granular" });
  });

  it("then nothing turns on the React Server flags that force legacy chunking", () => {
    // @expo/cli getChunkingStrategyFromExpoConfig: either flag means "legacy".
    const experiments = resolvedExperiments();
    expect(experiments.reactServerComponentRoutes ?? false).toBe(false);
    expect(experiments.reactServerFunctions ?? false).toBe(false);
  });
});

describe("toolchain > given the lockfile", () => {
  // Below these, Expo ignores the key (same __common hash), or the runtime asks
  // for one comma-joined chunk URL and the page renders blank.
  const floors: Record<string, string> = {
    expo: "58.0.8",
    "@expo/cli": "58.1.7",
    "@expo/metro-config": "58.0.12",
  };

  const lockPackages = (
    JSON.parse(fs.readFileSync(path.join(workspaceRoot, "package-lock.json"), "utf8")) as {
      packages: Record<string, { version?: string }>;
    }
  ).packages;

  const atLeast = (version: string, floor: string) => {
    const [a, b] = [version, floor].map((value) =>
      value.split("-")[0].split(".").map(Number),
    );
    for (let index = 0; index < 3; index += 1) {
      if (a[index] !== b[index]) return a[index] > b[index];
    }
    return true;
  };

  it.each(Object.entries(floors))("then every copy of %s is at least %s", (name, floor) => {
    const copies = Object.entries(lockPackages).filter(([key]) =>
      key === `node_modules/${name}` || key.endsWith(`/node_modules/${name}`),
    );
    expect(copies.length).toBeGreaterThan(0);
    const below = copies
      .filter(([, entry]) => !atLeast(entry.version ?? "0.0.0", floor))
      .map(([key, entry]) => `${key}@${entry.version}`);
    expect(below).toEqual([]);
  });
});

describe("check-web-chunks > given an export", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { force: true, recursive: true });
  });

  function exportDir(files: Record<string, string>) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "web-chunks-"));
    dirs.push(root);
    for (const [relative, body] of Object.entries(files)) {
      const full = path.join(root, relative);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, body);
    }
    return root;
  }

  const shell = (...scripts: string[]) =>
    `<!DOCTYPE html><html><head>${scripts
      .map((name) => `<script src="/_expo/static/js/web/${name}" defer></script>`)
      .join("")}</head><body><div id="root"></div></body></html>`;

  // expo >= 58.0.8 puts its per-file chunk loader in the entry; it keys the
  // chunks that finished loading under this global. expo 58.0.7's loader has
  // no such key and requests a route's chunks as one comma-joined URL.
  const perFileLoader =
    "/* entry */ const u=`${s.__METRO_GLOBAL_PREFIX__??''}__expo_chunk_completion__`;";

  const granular = {
    "index.html": shell("__expo-metro-runtime-a1.js", "entry-b2.js"),
    "shops.html": shell("__expo-metro-runtime-a1.js", "entry-b2.js"),
    "_expo/static/js/web/__expo-metro-runtime-a1.js": "/* runtime */",
    "_expo/static/js/web/entry-b2.js": perFileLoader,
    "_expo/static/js/web/__shared-c3-d4.js": "/* shared by home and shops */",
    "_expo/static/js/web/shops-e5.js": "/* route */",
  };

  const legacy = {
    "index.html": shell("__expo-metro-runtime-a1.js", "__common-f6.js", "entry-b2.js"),
    "_expo/static/js/web/__expo-metro-runtime-a1.js": "/* runtime */",
    "_expo/static/js/web/__common-f6.js": "/* everything */",
    "_expo/static/js/web/entry-b2.js": perFileLoader,
    "_expo/static/js/web/shops-e5.js": "/* route */",
  };

  it("given granular chunks > then it passes and reports them", () => {
    expect(checkWebChunks(exportDir(granular))).toEqual({
      pages: 2,
      sharedChunks: 1,
      shellScripts: [
        "/_expo/static/js/web/__expo-metro-runtime-a1.js",
        "/_expo/static/js/web/entry-b2.js",
      ],
    });
  });

  it("given the legacy __common chunk in index.html > then it fails and names the fix", () => {
    const root = exportDir(legacy);
    expect(() => checkWebChunks(root)).toThrow(/index\.html loads .*__common-f6\.js.*granular/);
  });

  it("given the legacy fallback > then the error names all three causes, not only the config key", () => {
    // @expo/cli forces legacy on either React Server flag, and
    // @expo/metro-config falls back when a web worker's code uses import().
    let message = "";
    try {
      checkWebChunks(exportDir(legacy));
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/experiments\.chunking\.mode "granular"/);
    expect(message).toMatch(/expo .*58\.0\.8/);
    expect(message).toMatch(/reactServerComponentRoutes/);
    expect(message).toMatch(/reactServerFunctions/);
    expect(message).toMatch(/web worker/);
  });

  it("given pages in folders, as the static export writes /legal and /category (#4020) > then it reads them too", () => {
    const nested = { ...granular, "legal/index.html": shell("__expo-metro-runtime-a1.js", "entry-b2.js") };
    expect(checkWebChunks(exportDir(nested)).pages).toBe(3);

    const root = exportDir({
      ...nested,
      "legal/index.html": shell("__expo-metro-runtime-a1.js", "__common-f6.js", "entry-b2.js"),
    });
    expect(() => checkWebChunks(root)).toThrow(/legal\/index\.html loads .*__common-f6\.js/);
  });

  it("given only a route shell still links __common > then it fails on that page", () => {
    const root = exportDir({
      ...granular,
      "shops.html": shell("__expo-metro-runtime-a1.js", "__common-f6.js", "entry-b2.js"),
    });
    expect(() => checkWebChunks(root)).toThrow(/shops\.html loads .*__common-f6\.js/);
  });

  it("given no __shared chunks > then it fails: the export was not split", () => {
    const root = exportDir({
      "index.html": shell("__expo-metro-runtime-a1.js", "entry-b2.js"),
      "_expo/static/js/web/__expo-metro-runtime-a1.js": "/* runtime */",
      "_expo/static/js/web/entry-b2.js": "/* entry */",
    });
    expect(() => checkWebChunks(root)).toThrow(/no __shared-\*\.js chunks/);
  });

  it("given index.html loads a script the export lacks > then it fails", () => {
    const root = exportDir({
      ...granular,
      "index.html": shell("__expo-metro-runtime-a1.js", "entry-missing.js"),
    });
    expect(() => checkWebChunks(root)).toThrow(/entry-missing\.js, which is not in/);
  });

  it("given no export > then it fails loudly", () => {
    expect(() => checkWebChunks(exportDir({}))).toThrow(/expo export/);
  });

  it("given index.html loads no per-file chunk loader > then it fails: chunk URLs would be comma-joined", () => {
    // expo 58.0.7's loader turned a route's chunk list into one "a.js,b.js"
    // URL, which 404s, and the page rendered blank.
    const root = exportDir({
      ...granular,
      "_expo/static/js/web/entry-b2.js": "/* entry with a string-only loader */",
    });
    expect(() => checkWebChunks(root)).toThrow(/__expo_chunk_completion__.*comma-joined/s);
  });

  it("given the loader sits only in a chunk index.html does not load > then it still fails", () => {
    const root = exportDir({
      ...granular,
      "_expo/static/js/web/entry-b2.js": "/* entry */",
      "_expo/static/js/web/shops-e5.js": perFileLoader,
    });
    expect(() => checkWebChunks(root)).toThrow(/__expo_chunk_completion__/);
  });

  describe("given the command line, as export:web runs it", () => {
    const realScript = path.join(mobileRoot, "scripts", "check-web-chunks.mjs");

    function run(script: string, args: string[], cwd = mobileRoot) {
      return spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8" });
    }

    /*
     * The run guard used to compare import.meta.url (a percent-encoded URL of
     * the real path) with `file://${process.argv[1]}` (the path as typed). From
     * a checkout path with a space, a Thai folder name, `%` or `#`, or through
     * a symlink, the two differ, the check did nothing, and export:web went on
     * with exit 0 (#4148 review).
     */
    function awkwardCopy() {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "web-chunks-cli-"));
      dirs.push(root);
      const scripts = path.join(root, "my apps #1 100% ไทย", "scripts");
      fs.mkdirSync(scripts, { recursive: true });
      for (const name of ["check-web-chunks.mjs", "webStaticExport.mjs"]) {
        fs.copyFileSync(path.join(path.dirname(realScript), name), path.join(scripts, name));
      }
      return path.join(scripts, "check-web-chunks.mjs");
    }

    function symlinkedScript() {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "web-chunks-link-"));
      dirs.push(root);
      fs.symlinkSync(path.dirname(realScript), path.join(root, "linked scripts"));
      return path.join(root, "linked scripts", "check-web-chunks.mjs");
    }

    it("given a legacy export > then it exits non-zero and prints why", () => {
      const result = run(realScript, ["--output-dir", exportDir(legacy)]);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toMatch(/index\.html loads .*__common-f6\.js/);
    });

    it("given a granular export > then it exits 0 and prints the summary", () => {
      const result = run(realScript, ["--output-dir", exportDir(granular)]);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toMatch(/^check-web-chunks: 1 shared route chunks; /m);
    });

    it("given a relative --output-dir > then it resolves it from apps/app, not from the shell's folder", () => {
      // test:full passes WEB_EXPORT_DIR; a relative value is apps/app-based.
      const outputDir = exportDir(granular);
      const relative = path.relative(mobileRoot, outputDir);
      // Deeper than apps/app, so the `..` steps cannot climb to / from both
      // folders and land on the same path.
      const depth = mobileRoot.split(path.sep).length + 2;
      const cwd = path.join(exportDir({}), ...Array.from({ length: depth }, (_, i) => `d${i}`));
      fs.mkdirSync(cwd, { recursive: true });

      expect(path.resolve(cwd, relative)).not.toBe(outputDir);
      const result = run(realScript, ["--output-dir", relative], cwd);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toMatch(/1 shared route chunks/);
    });

    it("given a path with a space, '#', '%' and Thai > then it still fails a legacy export", () => {
      const result = run(awkwardCopy(), ["--output-dir", exportDir(legacy)]);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toMatch(/__common-f6\.js/);
    });

    it("given the script reached through a symlink > then it still fails a legacy export", () => {
      const result = run(symlinkedScript(), ["--output-dir", exportDir(legacy)]);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toMatch(/__common-f6\.js/);
    });

    it("given either awkward path and a granular export > then it runs and passes", () => {
      for (const script of [awkwardCopy(), symlinkedScript()]) {
        const result = run(script, ["--output-dir", exportDir(granular)]);
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout, script).toMatch(/^check-web-chunks: /m);
      }
    });
  });
});

describe("package.json > given export:web", () => {
  const script = (
    JSON.parse(fs.readFileSync(path.join(mobileRoot, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    }
  ).scripts["export:web"];

  it("then the chunk check runs on the same output dir, after the route shells exist", () => {
    const stamp = script.indexOf("node scripts/finalize-web-routes.mjs");
    const check = script.indexOf(
      "node scripts/check-web-chunks.mjs --output-dir ${WEB_EXPORT_DIR:-dist}",
    );
    expect(stamp).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(stamp);
    expect(script.slice(stamp, check)).toMatch(/&&\s*$/);
  });
});
