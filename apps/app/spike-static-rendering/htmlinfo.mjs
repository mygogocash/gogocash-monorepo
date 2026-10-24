// Usage: node htmlinfo.mjs <exportDir> <relative html file>...
// Prints title, description, canonical, robots, inline scripts (+sha256), word
// count of the visible body text (scripts/styles/tags stripped), and a sample.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const [dir, ...files] = process.argv.slice(2);
for (const rel of files) {
  const file = path.join(dir, rel);
  if (!fs.existsSync(file)) {
    console.log(`\n### ${rel}: MISSING`);
    continue;
  }
  const html = fs.readFileSync(file, "utf8");
  const pick = (re) => (html.match(re) || [, "(none)"])[1];
  const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/g)];
  const body = (html.split(/<body[^>]*>/)[1] || "")
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/[⏷-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const words = body ? body.split(" ").length : 0;
  console.log(`\n### ${rel}  (${html.length} bytes)`);
  console.log(`title: ${pick(/<title[^>]*>([\s\S]*?)<\/title>/)}`);
  console.log(`description: ${pick(/<meta[^>]*name="description"[^>]*content="([^"]*)"/)}`);
  console.log(`canonical: ${pick(/<link[^>]*rel="canonical"[^>]*href="([^"]*)"/)}`);
  console.log(`robots: ${pick(/<meta[^>]*name="robots"[^>]*content="([^"]*)"/)}`);
  console.log(`html lang: ${pick(/<html[^>]*lang="([^"]*)"/)}`);
  console.log(`inline scripts: ${inline.length}`);
  for (const [, attrs, content] of inline) {
    const hash = crypto.createHash("sha256").update(content).digest("base64");
    console.log(`  - attrs="${attrs.trim()}" len=${content.length} sha256-${hash} :: ${content.slice(0, 80).replace(/\s+/g, " ")}`);
  }
  console.log(`visible words: ${words}`);
  console.log(`text sample: ${body.slice(0, 600)}`);
}
