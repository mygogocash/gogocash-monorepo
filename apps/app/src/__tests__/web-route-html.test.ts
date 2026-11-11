import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { finalizeWebRoutes } from "../../scripts/finalize-web-routes.mjs";
import {
  LINK_PREVIEW_VIDEO,
  PUBLIC_PAGE_METADATA,
  XML_SITEMAP_PATHS,
} from "../../scripts/webPublicContent.mjs";
import {
  buildRouteHtml,
  routeHtmlFilename,
  stampLinkPreviewVideo,
  stampRouteUrls,
} from "../../scripts/webRouteHtml.mjs";

const mobileRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const SITE_URL = "https://gogocash.co";

/**
 * The real shell plus the bundle tags Expo injects on export, so the builders
 * are asserted against the shape they actually receive in CI — not against
 * public/index.html, which never reaches a browser as-is.
 */
function exportedShell(): string {
  const shell = fs.readFileSync(
    path.join(mobileRoot, "public", "index.html"),
    "utf8",
  );
  return shell.replace(
    "</head>",
    '  <script src="/_expo/static/js/web/entry-deadbeef.js" defer></script>\n  </head>',
  );
}

function tagValues(html: string, pattern: RegExp): string[] {
  return [...html.matchAll(pattern)].map((match) => match[1]);
}

describe("web route html", () => {
  describe("given the crawlable route allowlist", () => {
    it("then every sitemap path has head copy, in the same order", () => {
      expect(Object.keys(PUBLIC_PAGE_METADATA)).toEqual([...XML_SITEMAP_PATHS]);
    });

    it("then the root entry still matches the shell it describes", () => {
      // `/` is served by index.html itself and is never restamped, so this is
      // the only thing stopping the root entry drifting away from reality.
      const shell = fs.readFileSync(
        path.join(mobileRoot, "public", "index.html"),
        "utf8",
      );
      const title = shell.match(/<title>([\s\S]*?)<\/title>/)?.[1];
      const ogDescription = shell.match(
        /<meta\s+property="og:description"[\s\S]*?content="([\s\S]*?)"[\s\S]*?\/>/,
      )?.[1];
      expect(title).toBe(PUBLIC_PAGE_METADATA["/"].title);
      expect(ogDescription).toBe(PUBLIC_PAGE_METADATA["/"].description);
    });

    it("then titles and descriptions stay inside the length Google renders", () => {
      for (const [webPath, page] of Object.entries(PUBLIC_PAGE_METADATA)) {
        expect(page.title.length, `${webPath} title`).toBeLessThanOrEqual(60);
        if (webPath === "/") continue; // pinned to the shell above.
        expect(page.description.length, `${webPath} description`).toBeGreaterThanOrEqual(120);
        expect(page.description.length, `${webPath} description`).toBeLessThanOrEqual(160);
      }
    });

    it("then no two routes share a title or a description", () => {
      const titles = Object.values(PUBLIC_PAGE_METADATA).map((p) => p.title);
      const descriptions = Object.values(PUBLIC_PAGE_METADATA).map(
        (p) => p.description,
      );
      expect(new Set(titles).size).toBe(titles.length);
      expect(new Set(descriptions).size).toBe(descriptions.length);
    });
  });

  describe("given a stamped route shell", () => {
    it("then the canonical, og:url and every hreflang point at that route", () => {
      const html = buildRouteHtml(
        exportedShell(),
        SITE_URL,
        "/shops",
        PUBLIC_PAGE_METADATA["/shops"],
      );

      expect(tagValues(html, /<link rel="canonical" href="([^"]*)" \/>/g)).toEqual([
        "https://gogocash.co/shops",
      ]);
      expect(
        tagValues(html, /<meta property="og:url" content="([^"]*)" \/>/g),
      ).toEqual(["https://gogocash.co/shops"]);
      expect(
        tagValues(
          html,
          /<link rel="alternate" hreflang="(?:th|en|x-default)" href="([^"]*)" \/>/g,
        ),
      ).toEqual([
        "https://gogocash.co/shops",
        "https://gogocash.co/shops",
        "https://gogocash.co/shops",
      ]);
    });

    it("then no tag still claims the page is the homepage", () => {
      const html = buildRouteHtml(
        exportedShell(),
        SITE_URL,
        "/privacy-notice",
        PUBLIC_PAGE_METADATA["/privacy-notice"],
      );
      // The bug this whole path exists to kill: any of these pointing at `/`
      // tells Google the route is a duplicate of the homepage.
      expect(html).not.toContain('rel="canonical" href="https://gogocash.co/"');
      expect(html).not.toContain('property="og:url" content="https://gogocash.co/"');
      expect(html).not.toContain('hreflang="th" href="https://gogocash.co/"');
    });

    it("then the title and description are the route's own", () => {
      const page = PUBLIC_PAGE_METADATA["/quest"];
      const html = buildRouteHtml(exportedShell(), SITE_URL, "/quest", page);

      expect(html).toContain(`<title>${page.title}</title>`);
      expect(html).toContain(
        `<meta name="description" content="${page.description}" />`,
      );
      expect(html).toContain(
        `<meta property="og:title" content="${page.title}" />`,
      );
      expect(html).toContain(
        `<meta name="twitter:title" content="${page.title}" />`,
      );
      // og:image:alt / twitter:image:alt keep the homepage wording on purpose:
      // they describe the shared brand OG card, which every route still uses.
      // What must not survive are the tags Google reads as page identity.
      const homepage = PUBLIC_PAGE_METADATA["/"];
      for (const identityTag of [
        `<title>${homepage.title}</title>`,
        `<meta property="og:title" content="${homepage.title}" />`,
        `<meta name="twitter:title" content="${homepage.title}" />`,
        `<meta property="og:description" content="${homepage.description}" />`,
        `<meta name="twitter:description" content="${homepage.description}" />`,
      ]) {
        expect(html).not.toContain(identityTag);
      }
    });

    it("then the inline scripts are untouched, so the pinned CSP hashes still match", () => {
      // nginx.conf.template pins a sha256 per inline <script> in index.html
      // (web-csp.test.ts). A stamped route serves under that same policy, so a
      // single byte of drift here would blank the page in production.
      const shell = exportedShell();
      const inline = (html: string) =>
        [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(
          (match) => match[1],
        );
      const before = inline(shell);
      expect(before.length).toBeGreaterThan(0);
      for (const [webPath, page] of Object.entries(PUBLIC_PAGE_METADATA)) {
        if (webPath === "/") continue;
        const html = buildRouteHtml(shell, SITE_URL, webPath, page);
        expect(inline(html), webPath).toEqual(before);
        expect(html).toContain("/_expo/static/js/web/entry-deadbeef.js");
      }
    });

    it("then a shell whose head tags moved fails the build instead of shipping", () => {
      const withoutCanonical = exportedShell().replace(
        /<link rel="canonical"[^>]*\/>/,
        "",
      );
      expect(() =>
        buildRouteHtml(
          withoutCanonical,
          SITE_URL,
          "/shops",
          PUBLIC_PAGE_METADATA["/shops"],
        ),
      ).toThrow(/exactly one link rel="canonical"/);
    });
  });

  describe("given the nginx try_files chain", () => {
    it("then each route maps to the $uri.html file nginx looks for", () => {
      expect(routeHtmlFilename("/shops")).toBe("shops.html");
      expect(routeHtmlFilename("/privacy-notice")).toBe("privacy-notice.html");
      expect(() => routeHtmlFilename("/")).toThrow(/index\.html/);
    });

    it("then finalize writes one file per non-root route beside the shell", () => {
      const outputDir = fs.mkdtempSync(
        path.join(os.tmpdir(), "gogocash-route-html-"),
      );
      fs.writeFileSync(path.join(outputDir, "index.html"), exportedShell());

      const written = finalizeWebRoutes({ outputDir, siteUrl: SITE_URL });

      expect(written).toEqual([
        "index.html",
        ...XML_SITEMAP_PATHS.filter((p: string) => p !== "/").map((p: string) =>
          routeHtmlFilename(p),
        ),
      ]);
      const shops = fs.readFileSync(path.join(outputDir, "shops.html"), "utf8");
      expect(shops).toContain(
        '<link rel="canonical" href="https://gogocash.co/shops" />',
      );
      // index.html keeps the homepage copy but takes its host from siteUrl, so
      // a staging export stops claiming to be the production apex.
      const index = fs.readFileSync(path.join(outputDir, "index.html"), "utf8");
      expect(index).toContain(`<title>${PUBLIC_PAGE_METADATA["/"].title}</title>`);
      expect(index).toContain('<link rel="canonical" href="https://gogocash.co/" />');
      fs.rmSync(outputDir, { recursive: true, force: true });
    });

    it("then the homepage keeps its authored bilingual description", () => {
      // PUBLIC_PAGE_METADATA["/"].description is the ENGLISH OG copy. The
      // shell's <meta name="description"> is bilingual and the Thai half is the
      // apex's Thai-SERP copy, so the root route is stamped for URLs only.
      // Rewriting it from the metadata would silently delete the Thai.
      const outputDir = fs.mkdtempSync(
        path.join(os.tmpdir(), "gogocash-route-html-root-copy-"),
      );
      const shell = exportedShell();
      fs.writeFileSync(path.join(outputDir, "index.html"), shell);

      finalizeWebRoutes({ outputDir, siteUrl: SITE_URL });

      const description = (html: string) =>
        html.match(/<meta\s+name="description"[\s\S]*?\/>/)?.[0];
      const index = fs.readFileSync(path.join(outputDir, "index.html"), "utf8");
      expect(description(index)).toBe(description(shell));
      expect(index.match(/<title>[\s\S]*?<\/title>/)?.[0]).toBe(
        shell.match(/<title>[\s\S]*?<\/title>/)?.[0],
      );
      // ...while a non-root route does take the metadata copy.
      const shops = fs.readFileSync(path.join(outputDir, "shops.html"), "utf8");
      expect(description(shops)).toBe(
        `<meta name="description" content="${PUBLIC_PAGE_METADATA["/shops"].description}" />`,
      );
      fs.rmSync(outputDir, { recursive: true, force: true });
    });

    it("then stamping the root rewrites its URLs and nothing else", () => {
      const shell = exportedShell();
      const stamped = stampRouteUrls(shell, "https://app-staging.gogocash.co", "/");

      expect(stamped).toContain(
        '<link rel="canonical" href="https://app-staging.gogocash.co/" />',
      );
      expect(stamped).toContain(
        '<meta property="og:url" content="https://app-staging.gogocash.co/" />',
      );
      // Everything that is not a URL-identity tag survives byte-for-byte.
      const copy = (html: string) =>
        [
          html.match(/<title>[\s\S]*?<\/title>/)?.[0],
          html.match(/<meta\s+name="description"[\s\S]*?\/>/)?.[0],
          html.match(/<meta\s+property="og:title"[\s\S]*?\/>/)?.[0],
          html.match(/<meta\s+property="og:description"[\s\S]*?\/>/)?.[0],
          html.match(/<meta\s+name="twitter:description"[\s\S]*?\/>/)?.[0],
        ];
      expect(copy(stamped)).toEqual(copy(shell));
    });

    it("then a staging export never claims to be the production apex", () => {
      const outputDir = fs.mkdtempSync(
        path.join(os.tmpdir(), "gogocash-route-html-staging-"),
      );
      fs.writeFileSync(path.join(outputDir, "index.html"), exportedShell());

      finalizeWebRoutes({
        outputDir,
        siteUrl: "https://app-staging.gogocash.co",
      });

      for (const file of ["index.html", "shops.html"]) {
        const html = fs.readFileSync(path.join(outputDir, file), "utf8");
        expect(html, file).not.toContain('href="https://gogocash.co/"');
        expect(html, file).toContain("https://app-staging.gogocash.co");
      }
      fs.rmSync(outputDir, { recursive: true, force: true });
    });

    it("then a duplicated head tag fails the build instead of picking one", () => {
      const doubled = exportedShell().replace(
        /(<link rel="canonical"[^>]*\/>)/,
        "$1\n    $1",
      );
      expect(() =>
        buildRouteHtml(doubled, SITE_URL, "/shops", PUBLIC_PAGE_METADATA["/shops"]),
      ).toThrow(/found 2/);
    });

    it("then copy with HTML-significant characters is escaped, not injected", () => {
      const html = buildRouteHtml(exportedShell(), SITE_URL, "/shops", {
        title: 'Deals " & <b>now</b>',
        description: 'Save " & <script>alert(1)</script> more',
      });

      expect(html).toContain(
        '<meta name="description" content="Save &quot; &amp; &lt;script&gt;alert(1)&lt;/script&gt; more" />',
      );
      expect(html).toContain("<title>Deals \" &amp; &lt;b&gt;now&lt;/b&gt;</title>");
      expect(html).not.toContain("<script>alert(1)</script>");
    });

    it("then a route path that escapes the output dir is rejected", () => {
      expect(() => routeHtmlFilename("/../evil")).toThrow(/must not traverse/);
      for (const webPath of XML_SITEMAP_PATHS) {
        expect(webPath, webPath).toMatch(/^\/[a-z-]*$/);
      }
      expect(() => routeHtmlFilename("https://evil.example/x")).toThrow(
        /root-relative/,
      );
      expect(() => routeHtmlFilename("//evil.example/x")).toThrow(
        /root-relative/,
      );
    });

    it("then a route that would overwrite an exported asset fails the build", () => {
      const outputDir = fs.mkdtempSync(
        path.join(os.tmpdir(), "gogocash-route-html-collision-"),
      );
      fs.writeFileSync(path.join(outputDir, "index.html"), exportedShell());
      fs.writeFileSync(path.join(outputDir, "shops.html"), "<!-- emitted -->");

      expect(() => finalizeWebRoutes({ outputDir, siteUrl: SITE_URL })).toThrow(
        /refusing to overwrite an emitted asset/,
      );
      fs.rmSync(outputDir, { recursive: true, force: true });
    });

    it("then finalize refuses to run before the export", () => {
      const outputDir = fs.mkdtempSync(
        path.join(os.tmpdir(), "gogocash-route-html-empty-"),
      );
      expect(() => finalizeWebRoutes({ outputDir, siteUrl: SITE_URL })).toThrow(
        /must run after/,
      );
      fs.rmSync(outputDir, { recursive: true, force: true });
    });
  });

  /*
   * Rich link previews: a JPEG card every chat app can draw, plus the
   * LINK_PREVIEW_VIDEO clip for the apps that play og:video. nginx answers the
   * home page, the invite links members share and /referral with index.html,
   * so that is the one file the clip is stamped into.
   */
  describe("given a link preview", () => {
    const JPEG_CARD = [
      "og:image=https://gogocash.co/home/og-overview.jpg",
      "og:image:secure_url=https://gogocash.co/home/og-overview.jpg",
      "og:image:type=image/jpeg",
      "og:image:width=1200",
      "og:image:height=630",
      `og:image:alt=${PUBLIC_PAGE_METADATA["/"].title}`,
    ];
    const clipTags = (url: string) => [
      `og:video=${url}`,
      `og:video:secure_url=${url}`,
      "og:video:type=video/mp4",
      "og:video:width=1200",
      "og:video:height=630",
    ];
    /** Every og:image* and og:video* tag, in document order. */
    const ogMedia = (html: string) =>
      [
        ...html.matchAll(
          /<meta property="(og:(?:image|video)[^"]*)" content="([^"]*)" \/>/g,
        ),
      ].map(([, property, content]) => `${property}=${content}`);

    const dirs: string[] = [];
    afterEach(() => {
      for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
    });

    function finalized(): string {
      const outputDir = fs.mkdtempSync(
        path.join(os.tmpdir(), "gogocash-route-html-preview-"),
      );
      dirs.push(outputDir);
      fs.writeFileSync(path.join(outputDir, "index.html"), exportedShell());
      finalizeWebRoutes({ outputDir, siteUrl: SITE_URL });
      return outputDir;
    }

    /** The file nginx's `try_files` answers `link` with; the query never reaches it. */
    function served(outputDir: string, link: string): string {
      const { pathname } = new URL(link);
      for (const candidate of [
        pathname,
        `${pathname}/index.html`,
        `${pathname}.html`,
        "/index.html",
      ]) {
        const file = path.join(outputDir, candidate);
        if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
          return fs.readFileSync(file, "utf8");
        }
      }
      throw new Error(`nothing in the export answers ${link}`);
    }

    it("then the home page plays the clip after a complete 1200x630 JPEG card", () => {
      const clip = LINK_PREVIEW_VIDEO.url;
      expect(clip).toMatch(/^https:\/\/media\.gogocash\.co\/[^?#]+\.mp4$/);
      // The image group stays whole and comes first: Open Graph reads each
      // og:image:* tag as a property of the og:image before it.
      expect(ogMedia(served(finalized(), `${SITE_URL}/`))).toEqual([
        ...JPEG_CARD,
        ...clipTags(clip),
      ]);
    });

    it("then X gets the same JPEG card, matching the Open Graph tags", () => {
      const html = served(finalized(), `${SITE_URL}/`);
      const tag = (attribute: "name" | "property", key: string) =>
        html.match(
          new RegExp(`<meta\\s+${attribute}="${key}"\\s+content="([^"]*)"\\s*/>`),
        )?.[1];

      expect(tag("name", "twitter:card")).toBe("summary_large_image");
      expect(tag("name", "twitter:image")).toBe(
        "https://gogocash.co/home/og-overview.jpg",
      );
      for (const key of ["image", "image:alt", "title", "description"]) {
        expect(tag("name", `twitter:${key}`), key).toBe(tag("property", `og:${key}`));
      }
    });

    it("then invite links and /referral get the same generic card and clip", () => {
      // served() must follow the rule nginx really runs.
      const nginx = fs.readFileSync(path.join(mobileRoot, "nginx.conf.template"), "utf8");
      expect(nginx).toContain("try_files $uri $uri/ $uri.html /index.html;");

      const outputDir = finalized();
      for (const link of [
        `${SITE_URL}/?ref=K7M2QX`,
        `${SITE_URL}/?referral_id=64b7f0c2a1d3e4f5a6b7c8d9`,
        `${SITE_URL}/referral`,
      ]) {
        const html = served(outputDir, link);
        expect(ogMedia(html), link).toEqual([
          ...JPEG_CARD,
          ...clipTags(LINK_PREVIEW_VIDEO.url),
        ]);
        // The card names the site, never the inviter's code or id.
        expect(
          tagValues(html, /<meta property="og:url" content="([^"]*)" \/>/g),
          link,
        ).toEqual([`${SITE_URL}/`]);
      }
    });

    it("then the sitemap routes keep the JPEG card without the clip", () => {
      const outputDir = finalized();
      for (const webPath of XML_SITEMAP_PATHS.filter((p: string) => p !== "/")) {
        expect(ogMedia(served(outputDir, `${SITE_URL}${webPath}`)), webPath).toEqual(
          JPEG_CARD,
        );
      }
    });

    it("then a clip that is not https is refused", () => {
      for (const url of [
        "http://media.gogocash.co/clip.mp4",
        "//media.gogocash.co/clip.mp4",
        "/clip.mp4",
      ]) {
        expect(
          () => stampLinkPreviewVideo(exportedShell(), { ...LINK_PREVIEW_VIDEO, url }),
          url,
        ).toThrow(/https/);
      }
    });

    it("then a shell that already carries a clip is refused instead of shipping two", () => {
      const once = stampLinkPreviewVideo(exportedShell(), LINK_PREVIEW_VIDEO);
      expect(() => stampLinkPreviewVideo(once, LINK_PREVIEW_VIDEO)).toThrow(
        /already carries og:video/,
      );
    });
  });

  /*
   * export:web runs `node scripts/finalize-web-routes.mjs`. Its run guard used
   * to compare import.meta.url (a percent-encoded URL of the real path) with
   * `file://${process.argv[1]}` (the path as typed), so from a checkout path
   * with a space, a Thai folder name, `%` or `#`, or through a symlink, it
   * wrote no route shells and exited 0 (#4148 review).
   */
  describe("given the command line, as export:web runs it", () => {
    const scriptsDir = path.join(mobileRoot, "scripts");
    const dirs: string[] = [];
    afterEach(() => {
      for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
    });

    function tempDir(prefix: string) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
      dirs.push(dir);
      return dir;
    }

    function exported() {
      const outputDir = tempDir("gogocash-route-html-cli-");
      fs.writeFileSync(path.join(outputDir, "index.html"), exportedShell());
      return outputDir;
    }

    function run(script: string, outputDir: string) {
      return spawnSync(process.execPath, [script, "--output-dir", outputDir], {
        encoding: "utf8",
        env: { ...process.env, EXPO_PUBLIC_FRONTEND_URL: SITE_URL },
      });
    }

    function awkwardCopy() {
      const scripts = path.join(tempDir("gogocash-route-html-copy-"), "my apps #1 100% ไทย", "scripts");
      fs.mkdirSync(scripts, { recursive: true });
      for (const name of ["finalize-web-routes.mjs", "webPublicContent.mjs", "webRouteHtml.mjs"]) {
        fs.copyFileSync(path.join(scriptsDir, name), path.join(scripts, name));
      }
      return path.join(scripts, "finalize-web-routes.mjs");
    }

    function symlinkedScript() {
      const root = tempDir("gogocash-route-html-link-");
      fs.symlinkSync(scriptsDir, path.join(root, "linked scripts"));
      return path.join(root, "linked scripts", "finalize-web-routes.mjs");
    }

    it.each([
      ["the repo path", () => path.join(scriptsDir, "finalize-web-routes.mjs")],
      ["a path with a space, '#', '%' and Thai", awkwardCopy],
      ["a symlinked folder", symlinkedScript],
    ])("given %s > then it writes the route shells", (_label, script) => {
      const outputDir = exported();
      const result = run(script(), outputDir);

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toMatch(/^finalize-web-routes: wrote \d+ route shells/m);
      const shops = fs.readFileSync(path.join(outputDir, "shops.html"), "utf8");
      expect(shops).toContain('<link rel="canonical" href="https://gogocash.co/shops" />');
    });

    it("given no export > then it exits non-zero instead of skipping", () => {
      const result = run(symlinkedScript(), tempDir("gogocash-route-html-cli-empty-"));
      expect(result.status).not.toBe(0);
      expect(result.stderr).toMatch(/must run after/);
    });
  });
});
