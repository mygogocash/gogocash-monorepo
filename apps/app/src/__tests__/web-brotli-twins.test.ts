import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { MIN_BYTES, precompressWebAssets } from "../../scripts/precompress-web-assets.mjs";

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relative: string) => fs.readFileSync(path.join(mobileRoot, relative), "utf8");

/*
 * #3929: the web bundles went out gzip, never Brotli (the 7.85 MB shared chunk
 * was 2.19 MB on the wire). nginx:alpine has no brotli module, so the build
 * writes `.js.br` twins and nginx picks one by Accept-Encoding.
 */
describe("precompress-web-assets", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { force: true, recursive: true });
  });

  function exportDir(files: Record<string, string | Buffer>) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "precompress-"));
    dirs.push(root);
    for (const [relative, body] of Object.entries(files)) {
      const full = path.join(root, relative);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, body);
    }
    return root;
  }

  const bundle = `__d(function(){${"var gogocash = 1;".repeat(400)}});`;

  it("given bundles > then each gets a twin that decompresses to the exact bytes", () => {
    const root = exportDir({
      "_expo/static/js/web/entry-abc.js": bundle,
      "_expo/static/js/web/__common-def.js": `${bundle}${bundle}`,
    });
    const result = precompressWebAssets(root);
    expect(result.written).toBe(2);
    for (const name of ["entry-abc.js", "__common-def.js"]) {
      const file = path.join(root, "_expo/static/js/web", name);
      const twin = fs.readFileSync(`${file}.br`);
      expect(zlib.brotliDecompressSync(twin).equals(fs.readFileSync(file))).toBe(true);
      expect(twin.length).toBeLessThan(fs.statSync(file).size);
    }
  });

  it("given a source map or a tiny file > then no twin is written", () => {
    const root = exportDir({
      "_expo/static/js/web/entry-abc.js": bundle,
      "_expo/static/js/web/entry-abc.js.map": JSON.stringify({ mappings: bundle }),
      "_expo/static/js/web/tiny-123.js": "x".repeat(MIN_BYTES - 1),
    });
    precompressWebAssets(root);
    const names = fs.readdirSync(path.join(root, "_expo/static/js/web")).sort();
    // A `.js.map.br` would pass both the `*.map` deletion and nginx's `\.map$` 404.
    expect(names).toEqual(["entry-abc.js", "entry-abc.js.br", "entry-abc.js.map", "tiny-123.js"]);
  });

  it("given no export > then it fails loudly instead of shipping no twins", () => {
    const root = exportDir({ "index.html": "<html></html>" });
    expect(() => precompressWebAssets(root)).toThrow(/expo export/);
  });
});

describe("Dockerfiles > given a web image", () => {
  const step = "node apps/app/scripts/precompress-web-assets.mjs --dir /app/apps/app/dist";

  it.each(["Dockerfile.web.railway", "Dockerfile.web.depot"])(
    "%s > then twins are written after the source maps are gone",
    (dockerfile) => {
      const source = read(dockerfile);
      const precompress = source.indexOf(step);
      expect(precompress).toBeGreaterThan(-1);
      expect(source.lastIndexOf("-name '*.map' -delete")).toBeLessThan(precompress);
    },
  );

  it("Dockerfile.web.depot > then twins are written after PostHog rewrites the bundles", () => {
    const source = read("Dockerfile.web.depot");
    expect(source.indexOf("sourcemap inject")).toBeGreaterThan(-1);
    expect(source.indexOf("sourcemap inject")).toBeLessThan(source.indexOf(step));
  });
});

describe("nginx > given a bundle request", () => {
  const conf = read("nginx.conf.template");
  const jsBlock = conf.slice(
    conf.indexOf("location ~ ^/_expo/static/js/.+\\.js$ {"),
    conf.indexOf("location ~ ^/assets/.+\\.ttf$ {"),
  );

  it("then a br client gets the twin, labelled br, and everyone else the plain file", () => {
    expect(conf).toMatch(/map \$http_accept_encoding \$js_br_suffix \{[^}]*"~\*\\bbr\\b"\s+\.br;/);
    expect(conf).toMatch(/map \$uri \$js_content_encoding \{[^}]*"~\\\.js\\\.br\$"\s+br;/);
    expect(jsBlock).toContain("try_files  $uri$js_br_suffix $uri =404;");
    expect(jsBlock).toContain("add_header Content-Encoding $js_content_encoding;");
    expect(jsBlock).toContain('add_header Vary "Accept-Encoding";');
    expect(jsBlock).toContain('add_header Cache-Control "public, immutable";');
    expect(jsBlock).toContain('add_header X-Content-Type-Options "nosniff" always;');
  });

  it("then on-the-fly gzip can never re-encode the Brotli twin", () => {
    expect(jsBlock).toMatch(/text\/javascript\s+br;/);
    const gzipTypes = conf.match(/^\s*gzip_types\s+([^;]+);/m)?.[1].split(/\s+/) ?? [];
    expect(gzipTypes).toContain("application/javascript");
    expect(gzipTypes).not.toContain("text/javascript");
  });

  it("then source maps still 404 before the bundle location can serve them", () => {
    expect(conf.indexOf("location ~* \\.map$ {")).toBeLessThan(
      conf.indexOf("location ~ ^/_expo/static/js/.+\\.js$ {"),
    );
  });

  it("then a font goes out as font/ttf and gzipped", () => {
    const ttfBlock = conf.slice(conf.indexOf("location ~ ^/assets/.+\\.ttf$ {"));
    expect(ttfBlock).toMatch(/types \{\s*font\/ttf ttf;\s*\}/);
    expect(ttfBlock).toContain("gzip_types font/ttf;");
    expect(ttfBlock).toContain("gzip_vary  on;");
  });
});
