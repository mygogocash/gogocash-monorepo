// Visible-text size per exported page (Thai has no spaces, so count characters).
// Usage: node textlen.mjs <exportDir> <relative html file>...
import fs from "node:fs";
import path from "node:path";

const [dir, ...files] = process.argv.slice(2);
for (const rel of files) {
  const file = path.join(dir, rel);
  if (!fs.existsSync(file)) {
    console.log(`${rel}: MISSING`);
    continue;
  }
  const html = fs.readFileSync(file, "utf8");
  const body = (html.split(/<body[^>]*>/)[1] || "")
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/[⏷-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const cookie = body.includes("คุกกี้") ? " (incl. cookie banner)" : "";
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/) || [, ""])[1];
  const canonical = (html.match(/rel="canonical"[^>]*href="([^"]*)"/) || [, "-"])[1];
  console.log(`${rel}: ${body.replace(/\s/g, "").length} visible chars${cookie} | title="${title}" | canonical=${canonical}`);
}
