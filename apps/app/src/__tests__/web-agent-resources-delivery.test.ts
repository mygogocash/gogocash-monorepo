import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const nginx = readFileSync(
  join(__dirname, "..", "..", "nginx.conf.template"),
  "utf8",
);
const indexHtml = readFileSync(
  join(__dirname, "..", "..", "public", "index.html"),
  "utf8",
);

function parseLocationBlocks(
  conf: string,
): { selector: string; body: string }[] {
  const blocks: { selector: string; body: string }[] = [];
  const opener = /^[ \t]*location\s+([^{\n]+?)\s*\{/gm;
  let match: RegExpExecArray | null;
  while ((match = opener.exec(conf)) !== null) {
    let depth = 1;
    let cursor = opener.lastIndex;
    while (cursor < conf.length && depth > 0) {
      if (conf[cursor] === "{") depth += 1;
      else if (conf[cursor] === "}") depth -= 1;
      cursor += 1;
    }
    blocks.push({
      selector: match[1].trim(),
      body: conf.slice(opener.lastIndex, cursor - 1),
    });
  }
  return blocks;
}

function locationBody(selector: string): string {
  const block = parseLocationBlocks(nginx).find(
    (candidate) => candidate.selector === selector,
  );
  if (!block) {
    throw new Error(`nginx.conf.template has no location "${selector}"`);
  }
  return block.body;
}

const exactFiles = [
  {
    selector: "= /sitemap.md",
    type: "text/markdown",
    charsetTypes: "text/markdown",
  },
  {
    selector: "= /skills.md",
    type: "text/markdown",
    charsetTypes: "text/markdown",
  },
  {
    selector: "= /llms.txt",
    type: "text/plain",
    charsetTypes: null,
  },
  {
    selector: "= /robots.txt",
    type: "text/plain",
    charsetTypes: null,
  },
  {
    selector: "= /rss.xml",
    type: "application/rss+xml",
    charsetTypes: "application/rss+xml",
  },
  {
    selector: "= /sitemap.xml",
    type: "application/xml",
    charsetTypes: "application/xml",
  },
] as const;

describe("agent resource delivery", () => {
  it.each(exactFiles)(
    "nginx serves $selector with the real file, the pinned MIME, and a hard 404",
    ({ selector, type, charsetTypes }) => {
      const body = locationBody(selector);
      expect(body).toContain("types { }");
      expect(body).toContain(`default_type ${type};`);
      expect(body).toContain("charset utf-8;");
      if (charsetTypes) {
        expect(body).toContain(`charset_types ${charsetTypes};`);
      }
      expect(body).not.toContain(`default_type "${type}; charset=utf-8"`);
      expect(body).toContain("try_files $uri =404");
      expect(body).toContain('add_header Cache-Control "no-cache"');
      expect(body).toContain(
        'add_header X-Content-Type-Options "nosniff" always',
      );
    },
  );

  it("HTML head advertises RSS and llms.txt without dropping existing identity", () => {
    expect(indexHtml).toContain(
      '<link rel="alternate" type="application/rss+xml" title="GoGoCash" href="/rss.xml"',
    );
    expect(indexHtml).toContain(
      '<link rel="describedby" type="text/plain" title="llms.txt" href="/llms.txt"',
    );
    expect(indexHtml).toContain('<link rel="canonical" href="https://gogocash.co/"');
    expect(indexHtml).toContain('<link rel="manifest" href="/site.webmanifest"');
    expect(indexHtml).not.toContain("learn.gogocash.co");
  });
});
