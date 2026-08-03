import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  assertBundleHasNoSourcemaps,
  findSourcemapArtifacts,
  publishWebSourcemaps,
  stripBundleSourcemaps,
  stripSourceMappingComment,
} from "../../scripts/web-sourcemaps.mjs";

const EXPORTED_BUNDLE = {
  "_expo/static/js/web/entry-abc.js": "console.log(1)\n//# sourceMappingURL=entry-abc.js.map\n",
  "_expo/static/js/web/entry-abc.js.map": '{"version":3}',
};

const CREDENTIALS = {
  POSTHOG_CLI_API_KEY: "phx_test",
  POSTHOG_CLI_PROJECT_ID: "214303",
};

const createdDirs: string[] = [];

async function createBundle(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "gogocash-web-sourcemaps-"));
  createdDirs.push(dir);

  for (const [relativePath, contents] of Object.entries(files)) {
    const absolutePath = path.join(dir, relativePath);
    await mkdir(path.dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf8");
  }

  return dir;
}

afterEach(() => {
  createdDirs.length = 0;
});

describe("Expo web bundle sourcemap handling", () => {
  it("web sourcemaps > given a bundle with nested .map files > then every sourcemap is found", async () => {
    const dir = await createBundle({
      "index.html": "<!doctype html>",
      "_expo/static/js/web/entry-abc.js": "console.log(1)",
      "_expo/static/js/web/entry-abc.js.map": '{"version":3}',
      "_expo/static/css/app.css": "body{}",
      "_expo/static/css/app.css.map": '{"version":3}',
    });

    // Dockerfile.web does `COPY dist /usr/share/nginx/html`, so anything left
    // behind here is served publicly at the customer web domain.
    await expect(findSourcemapArtifacts(dir)).resolves.toEqual([
      "_expo/static/css/app.css.map",
      "_expo/static/js/web/entry-abc.js.map",
    ]);
  });

  it("web sourcemaps > given js ending in a sourceMappingURL comment > then only that comment is removed", async () => {
    const code = "console.log(1)\n//# sourceMappingURL=entry-abc.js.map\n";

    // Leaving the comment behind after deleting the .map makes every browser
    // with devtools open request a file that 404s.
    expect(stripSourceMappingComment(code)).toBe("console.log(1)\n");
  });

  it("web sourcemaps > given css using the /*# */ sourceMappingURL form > then it is removed", () => {
    const code = "body{}\n/*# sourceMappingURL=app.css.map */\n";

    expect(stripSourceMappingComment(code)).toBe("body{}\n");
  });

  it("web sourcemaps > given code that merely mentions sourceMappingURL in a string > then it is left alone", () => {
    const code = 'const marker = "//# sourceMappingURL=" + name;\n';

    expect(stripSourceMappingComment(code)).toBe(code);
  });

  it("web sourcemaps > given a bundle with no sourcemaps > then nothing is found", async () => {
    const dir = await createBundle({
      "index.html": "<!doctype html>",
      "_expo/static/js/web/entry-abc.js": "console.log(1)",
    });

    await expect(findSourcemapArtifacts(dir)).resolves.toEqual([]);
  });

  it("web sourcemaps > given an exported bundle > then stripping deletes the maps and their references", async () => {
    const dir = await createBundle({
      "_expo/static/js/web/entry-abc.js":
        "console.log(1)\n//# sourceMappingURL=entry-abc.js.map\n",
      "_expo/static/js/web/entry-abc.js.map": '{"version":3}',
      "_expo/static/css/app.css": "body{}\n/*# sourceMappingURL=app.css.map */\n",
      "_expo/static/css/app.css.map": '{"version":3}',
    });

    const removed = await stripBundleSourcemaps(dir);

    expect(removed).toEqual([
      "_expo/static/css/app.css.map",
      "_expo/static/js/web/entry-abc.js.map",
    ]);
    await expect(findSourcemapArtifacts(dir)).resolves.toEqual([]);
    await expect(
      readFile(path.join(dir, "_expo/static/js/web/entry-abc.js"), "utf8")
    ).resolves.toBe("console.log(1)\n");
    await expect(
      readFile(path.join(dir, "_expo/static/css/app.css"), "utf8")
    ).resolves.toBe("body{}\n");
  });

  it("web sourcemaps > given a bundle that still holds a .map > then the guard throws naming the file", async () => {
    const dir = await createBundle({
      "_expo/static/js/web/entry-abc.js": "console.log(1)",
      "_expo/static/js/web/entry-abc.js.map": '{"version":3}',
    });

    // This is the last line of defence before `docker build` copies dist/ into
    // a publicly served nginx image.
    await expect(assertBundleHasNoSourcemaps(dir)).rejects.toThrow(
      /_expo\/static\/js\/web\/entry-abc\.js\.map/
    );
  });

  it("web sourcemaps > given a stripped bundle > then the guard passes", async () => {
    const dir = await createBundle({
      "_expo/static/js/web/entry-abc.js": "console.log(1)",
    });

    await expect(assertBundleHasNoSourcemaps(dir)).resolves.toBeUndefined();
  });

  it("publish > given credentials > then injects and uploads before stripping the bundle", async () => {
    const dir = await createBundle(EXPORTED_BUNDLE);
    const run = vi.fn(async (_command: string, _args: string[]) => undefined);

    const result = await publishWebSourcemaps({
      bundleDir: dir,
      env: CREDENTIALS,
      log: vi.fn(),
      run,
    });

    // Inject must precede upload: it stamps the chunk IDs that tie the served
    // bundle to the uploaded symbol set.
    expect(run.mock.calls.map(([, args]) => args.slice(0, 2))).toEqual([
      ["sourcemap", "inject"],
      ["sourcemap", "upload"],
    ]);
    expect(result).toMatchObject({ removed: ["_expo/static/js/web/entry-abc.js.map"], uploaded: true });
    await expect(findSourcemapArtifacts(dir)).resolves.toEqual([]);
  });

  it("publish > given no api key > then upload is skipped but the bundle is still stripped and guarded", async () => {
    const dir = await createBundle(EXPORTED_BUNDLE);
    const run = vi.fn(async () => undefined);
    const log = vi.fn();

    const result = await publishWebSourcemaps({
      bundleDir: dir,
      env: { POSTHOG_CLI_PROJECT_ID: "214303" },
      log,
      run,
    });

    // A missing key must never become a silent source leak.
    expect(run).not.toHaveBeenCalled();
    expect(result).toMatchObject({ uploaded: false });
    expect(log.mock.calls.flat().join(" ")).toMatch(/POSTHOG_CLI_API_KEY/);
    await expect(findSourcemapArtifacts(dir)).resolves.toEqual([]);
  });

  it("publish > given the bundle directory is missing > then it fails pointing at the export step", async () => {
    const missing = path.join(tmpdir(), "gogocash-web-sourcemaps-does-not-exist");

    // Bare ENOENT in a deploy log tells an operator nothing about which step
    // to re-run.
    await expect(
      publishWebSourcemaps({ bundleDir: missing, env: CREDENTIALS, log: vi.fn(), run: vi.fn() })
    ).rejects.toThrow(/export:web/);
  });

  it("publish > given the upload fails > then the bundle is still stripped before the error surfaces", async () => {
    const dir = await createBundle(EXPORTED_BUNDLE);
    const uploadFailure = new Error("posthog-cli exited with code 1");
    const run = vi.fn(async (_command: string, args: string[]) => {
      if (args[1] === "upload") {
        throw uploadFailure;
      }
    });

    await expect(
      publishWebSourcemaps({ bundleDir: dir, env: CREDENTIALS, log: vi.fn(), run })
    ).rejects.toBe(uploadFailure);

    // A failed upload is worth failing the deploy over, but it must not leave
    // sourcemaps sitting in a bundle someone later packages by hand.
    await expect(findSourcemapArtifacts(dir)).resolves.toEqual([]);
  });
});
