import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  bundledLegalDocuments,
  loadBundledLegalDocument,
  type BundledLegalDocumentSlug,
} from "./bundledLegalDocuments";
import { currentPrivacyNoticeMarkdown } from "./currentPrivacyNoticeMarkdown";
import { currentTermsOfServiceMarkdown } from "./currentTermsOfServiceMarkdown";
import { sha256Hex } from "./runtimeLegalDocuments";

const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const canonicalText: Record<BundledLegalDocumentSlug, string> = {
  "privacy-notice": currentPrivacyNoticeMarkdown,
  "terms-of-service": currentTermsOfServiceMarkdown,
};

/*
 * #3929: the Privacy Notice and Terms text (244 KB) sat in the web bundle every
 * page downloads, because the revision table built each document's digest from
 * its text at import time. The table now carries the digest as a constant and
 * the text loads on demand, so these tests are what keeps the two in step.
 */
describe("bundled legal documents", () => {
  it.each(Object.keys(canonicalText) as BundledLegalDocumentSlug[])(
    "%s > given the bundled revision > then its contentSha256 is the digest of the text it loads",
    async (slug) => {
      const loaded = await loadBundledLegalDocument(slug);
      expect(loaded?.markdown).toBe(canonicalText[slug]);
      // A mismatch here means the text changed without its digest. Members accept
      // a digest, so update `contentSha256` (and the version, if the text is new).
      expect(bundledLegalDocuments[slug].contentSha256).toBe(
        sha256Hex(canonicalText[slug]),
      );
      expect(loaded).toEqual({
        ...bundledLegalDocuments[slug],
        markdown: canonicalText[slug],
      });
    },
  );

  it("revision table > given any bundled slug > then it carries metadata and no text", () => {
    for (const revision of Object.values(bundledLegalDocuments)) {
      expect(revision).not.toHaveProperty("markdown");
    }
  });

  it("loadBundledLegalDocument > given a slug with no bundled copy > then it resolves undefined", async () => {
    await expect(loadBundledLegalDocument("program-rules")).resolves.toBeUndefined();
  });

  it("app source > given the legal text modules > then only the on-demand loader imports them", () => {
    const textModules = [
      "currentPrivacyNoticeMarkdown",
      "currentTermsOfServiceMarkdown",
      "privacyNoticeMarkdown",
      "termOfUseMarkdown",
    ];
    const staticImport = new RegExp(
      String.raw`from\s+["'][^"']*/(${textModules.join("|")})["']`,
    );
    // Each current* module builds on its base text; that edge stays inside the
    // lazily loaded chunk.
    const allowedStatic = new Set([
      "src/legal/currentPrivacyNoticeMarkdown.ts",
      "src/legal/currentTermsOfServiceMarkdown.ts",
    ]);
    const offenders = sourceFiles(["src", "app"])
      .filter((file) => !allowedStatic.has(file))
      .filter((file) => staticImport.test(readFileSync(join(mobileRoot, file), "utf8")));
    expect(offenders).toEqual([]);

    const loader = readFileSync(join(mobileRoot, "src/legal/bundledLegalDocuments.ts"), "utf8");
    expect(loader).toContain('import("./currentPrivacyNoticeMarkdown")');
    expect(loader).toContain('import("./currentTermsOfServiceMarkdown")');
  });
});

function sourceFiles(roots: string[]): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        if (name !== "__tests__" && name !== "node_modules") walk(full);
      } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
        files.push(relative(mobileRoot, full));
      }
    }
  };
  for (const root of roots) walk(join(mobileRoot, root));
  return files;
}
