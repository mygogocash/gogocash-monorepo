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
    selector: "= /auth.md",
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

  // RFC 9727 §4: the catalog's media type is application/linkset+json. It has
  // no file extension, so without `types { }` + default_type it would inherit
  // the generic /.well-known/ block's application/json.
  it("nginx serves /.well-known/api-catalog as application/linkset+json with a hard 404", () => {
    const body = locationBody("= /.well-known/api-catalog");
    expect(body).toContain("types { }");
    expect(body).toContain("default_type application/linkset+json;");
    expect(body).toContain("try_files $uri =404");
    expect(body).toContain('add_header Cache-Control "no-cache"');
    expect(body).toContain('add_header X-Content-Type-Options "nosniff" always');
  });

  // nginx skips regex locations once a `^~` prefix wins, and the generic
  // `^~ /.well-known/` block would serve SKILL.md as application/json. The
  // longer agent-skills prefix wins instead and types SKILL.md itself.
  it("nginx serves the agent skills index as JSON and SKILL.md as markdown", () => {
    const body = locationBody("^~ /.well-known/agent-skills/");
    expect(body).toContain("default_type application/json;");
    expect(body).toContain("try_files $uri =404");
    const skillMd = locationBody("~ \\.md$");
    expect(skillMd).toContain("types { }");
    expect(skillMd).toContain("default_type text/markdown;");
    expect(skillMd).toContain("charset_types text/markdown;");
    expect(skillMd).toContain("try_files $uri =404");
    expect(skillMd).toContain('add_header X-Content-Type-Options "nosniff" always');
  });

  // RFC 8288 / RFC 9727 §3: discovery Link headers on the HTML documents,
  // homepage included. Only registered relation types.
  it("HTML responses carry Link headers for the API catalog, docs and llms.txt", () => {
    const body = locationBody("/");
    const link = body.match(/add_header Link '([^']+)' always;/);
    expect(link).not.toBeNull();
    const value = link![1];
    expect(value).toContain('</.well-known/api-catalog>; rel="api-catalog"');
    expect(value).toContain('<https://docs.gogocash.co/>; rel="service-doc"');
    expect(value).toContain('</llms.txt>; rel="describedby"; type="text/plain"');
  });

  // Markdown for Agents: `Accept: text/markdown` gets the page's markdown twin,
  // everyone else keeps the HTML document. The `-f` check means a path with no
  // twin (sign-in, member pages) still serves its normal HTML.
  it("an Accept: text/markdown request is answered from the page's markdown twin", () => {
    expect(nginx).toMatch(
      /map \$http_accept \$accepts_markdown \{[^}]*default\s+0;[^}]*"~\*text\/markdown"\s+1;/,
    );
    expect(nginx).toMatch(/map "\$accepts_markdown:\$uri" \$markdown_variant \{/);
    expect(nginx).toContain('"1:/" /_md/index.md;');
    expect(nginx).toContain('"~^1:/(?<md_page>[a-z0-9-]+)/?$" /_md/$md_page.md;');

    const html = locationBody("/");
    expect(html).toContain(
      "if (-f $document_root$markdown_variant) {\n            rewrite ^ $markdown_variant last;\n        }",
    );
    // Caches must not hand the markdown to a browser or the HTML to an agent.
    expect(html).toContain('add_header Vary "Accept" always;');

    const twin = locationBody("^~ /_md/");
    expect(twin).toContain("internal;");
    expect(twin).toContain("types { }");
    expect(twin).toContain("default_type text/markdown;");
    expect(twin).toContain("charset_types text/markdown;");
    expect(twin).toContain('add_header Vary "Accept" always;');
    expect(twin).toContain("try_files $uri =404");
  });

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
