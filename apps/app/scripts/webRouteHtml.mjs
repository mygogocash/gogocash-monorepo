/**
 * Stamps one crawlable HTML shell per public route.
 *
 * `expo export --platform web` emits a SINGLE `index.html`, and nginx answers
 * every unmatched path with it (`try_files $uri $uri/ $uri.html /index.html`).
 * That shell carries a hardcoded homepage `<title>`, description and
 * `rel="canonical"`, so every route served a byte-identical document claiming
 * to BE `https://gogocash.co/`. Google honours that claim: the routes we submit
 * in sitemap.xml were reported as "Alternate page with proper canonical tag"
 * and never indexed on their own terms.
 *
 * The `$uri.html` leg of that try_files chain is the fix. Writing `shops.html`
 * next to `index.html` makes nginx serve it for `/shops` — same bundle, same
 * inline scripts (so the pinned CSP hashes still match), different <head>. No
 * app-runtime change and no reliance on Googlebot executing JavaScript.
 *
 * Pure builders only: finalize-web-routes.mjs does the file I/O so these can be
 * asserted directly in web-route-html.test.ts.
 */

/** Every tag below must appear EXACTLY once in the shell. */
function replaceOnce(html, pattern, replacement, label) {
  const matches = html.match(pattern);
  if (!matches || matches.length !== 1) {
    throw new Error(
      `Expected exactly one ${label} in the exported shell, found ${matches ? matches.length : 0}. ` +
        `public/index.html changed shape — update webRouteHtml.mjs rather than shipping a page that keeps the homepage's <head>.`,
    );
  }
  return html.replace(pattern, () => replacement);
}

function escapeAttribute(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeText(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

// Module-private: stampRouteUrls and routeHtmlFilename are the only callers, and
// knip fails the dead-code gate on an export nothing outside this file consumes.
function absolutePageUrl(siteUrl, webPath) {
  if (
    typeof webPath !== "string" ||
    !webPath.startsWith("/") ||
    webPath.startsWith("//") ||
    webPath.includes("://")
  ) {
    throw new Error(
      `Route path must be root-relative, got ${JSON.stringify(webPath)}`,
    );
  }
  const base = String(siteUrl).replace(/\/+$/, "");
  return webPath === "/" ? `${base}/` : `${base}${webPath}`;
}

/**
 * The tags that carry the page's IDENTITY as a URL: canonical, og:url and all
 * three hreflang alternates. Split out from the copy replacements because the
 * root route needs these — a staging export must not claim to be the apex —
 * while its title and description must stay exactly as authored in the shell.
 *
 * @param shellHtml the EXPORTED index.html (Expo has already injected the
 *   bundle <script> tags — building from public/index.html would ship a page
 *   with a correct <head> and no app).
 */
export function stampRouteUrls(shellHtml, siteUrl, webPath) {
  const href = escapeAttribute(absolutePageUrl(siteUrl, webPath));

  let html = replaceOnce(
    shellHtml,
    /<link\s+rel="canonical"[^>]*\/>/g,
    `<link rel="canonical" href="${href}" />`,
    'link rel="canonical"',
  );
  html = replaceOnce(
    html,
    /<meta\s+property="og:url"[^>]*\/>/g,
    `<meta property="og:url" content="${href}" />`,
    'meta property="og:url"',
  );
  // Both locales render from the same URL (the SPA switches language in place),
  // so every hreflang on a route points at that route, never at the homepage.
  for (const hreflang of ["th", "en", "x-default"]) {
    html = replaceOnce(
      html,
      new RegExp(`<link\\s+rel="alternate"\\s+hreflang="${hreflang}"[^>]*/>`, "g"),
      `<link rel="alternate" hreflang="${hreflang}" href="${href}" />`,
      `link rel="alternate" hreflang="${hreflang}"`,
    );
  }
  return html;
}

/**
 * URL stamping plus the route's own <head> copy. Only for non-root routes:
 * index.html already carries the homepage's authored copy, which is bilingual
 * (the Thai half targets Thai SERPs) and deliberately longer than the English
 * OG text, so rewriting it from PUBLIC_PAGE_METADATA would delete the Thai.
 *
 * @param shellHtml the EXPORTED index.html — see stampRouteUrls.
 */
export function buildRouteHtml(shellHtml, siteUrl, webPath, metadata) {
  if (!metadata || !metadata.title || !metadata.description) {
    throw new Error(`Missing title/description for route ${webPath}`);
  }
  const title = escapeAttribute(metadata.title);
  const description = escapeAttribute(metadata.description);

  let html = stampRouteUrls(shellHtml, siteUrl, webPath);
  html = replaceOnce(
    html,
    /<title>[\s\S]*?<\/title>/g,
    `<title>${escapeText(metadata.title)}</title>`,
    "<title>",
  );
  html = replaceOnce(
    html,
    /<meta\s+name="description"[\s\S]*?\/>/g,
    `<meta name="description" content="${description}" />`,
    'meta name="description"',
  );
  html = replaceOnce(
    html,
    /<meta\s+property="og:title"[\s\S]*?\/>/g,
    `<meta property="og:title" content="${title}" />`,
    'meta property="og:title"',
  );
  html = replaceOnce(
    html,
    /<meta\s+property="og:description"[\s\S]*?\/>/g,
    `<meta property="og:description" content="${description}" />`,
    'meta property="og:description"',
  );
  html = replaceOnce(
    html,
    /<meta\s+name="twitter:title"[\s\S]*?\/>/g,
    `<meta name="twitter:title" content="${title}" />`,
    'meta name="twitter:title"',
  );
  html = replaceOnce(
    html,
    /<meta\s+name="twitter:description"[\s\S]*?\/>/g,
    `<meta name="twitter:description" content="${description}" />`,
    'meta name="twitter:description"',
  );
  return html;
}

/**
 * The og:video tags for one clip (the set Next.js renders for an
 * `openGraph.videos` entry), placed after og:image:alt so the image group
 * stays whole: Open Graph reads each og:image:* tag as a property of the
 * og:image before it.
 *
 * Refuses a clip URL that is not absolute https (og:video:secure_url must be,
 * and a preview that embeds an http clip is mixed content) and a shell that
 * already carries og:video, which would ship two clips.
 *
 * @param shellHtml the EXPORTED index.html (see stampRouteUrls).
 * @param video LINK_PREVIEW_VIDEO from webPublicContent.mjs.
 */
export function stampLinkPreviewVideo(shellHtml, video) {
  if (/<meta\s+property="og:video/.test(shellHtml)) {
    throw new Error(
      "The exported shell already carries og:video. Set the clip in LINK_PREVIEW_VIDEO (webPublicContent.mjs), not in public/index.html.",
    );
  }
  const url = URL.canParse(video.url) ? new URL(video.url) : null;
  if (url?.protocol !== "https:") {
    throw new Error(
      `og:video must be an absolute https URL, got ${JSON.stringify(video.url)}`,
    );
  }
  const tags = [
    ["og:video", url.href],
    ["og:video:secure_url", url.href],
    ["og:video:type", video.type],
    ["og:video:width", video.width],
    ["og:video:height", video.height],
  ].map(
    ([property, value]) =>
      `<meta property="${property}" content="${escapeAttribute(value)}" />`,
  );

  const imageAlt = /<meta\s+property="og:image:alt"[^>]*\/>/g;
  const [anchor] = shellHtml.match(imageAlt) ?? [];
  return replaceOnce(
    shellHtml,
    imageAlt,
    [anchor, ...tags].join("\n    "),
    'meta property="og:image:alt"',
  );
}

/**
 * `/shops` -> `shops.html`, matching the `$uri.html` leg of the nginx
 * try_files chain. `/` keeps the shell's own index.html and is never restamped.
 */
export function routeHtmlFilename(webPath) {
  if (webPath === "/") {
    throw new Error("The root route is served by index.html itself");
  }
  absolutePageUrl("https://example.invalid", webPath);
  // The allowlist is a frozen in-repo constant, so this is not attacker
  // reachable — it is here so that adding a path with a `..` segment fails the
  // build instead of writing a file outside the export directory.
  if (webPath.split("/").includes("..")) {
    throw new Error(`Route path must not traverse, got ${JSON.stringify(webPath)}`);
  }
  return `${webPath.slice(1)}.html`;
}
