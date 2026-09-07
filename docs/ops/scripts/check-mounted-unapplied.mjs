import { execSync } from "child_process";
import fs from "fs";
import path from "path";

const file = path.resolve("docs/ops/impact-bulk-apply-progress-2026-09-06.md");
const content = fs.readFileSync(file, "utf-8");

const applied = new Set();
for (const line of content.split("\n")) {
  if (line.startsWith("|") && !line.startsWith("| UTC") && !line.startsWith("| ---")) {
    const parts = line.split("|").map(p => p.trim());
    if (parts.length >= 7) {
      const notes = parts[6];
      if (notes) {
        for (let b of notes.split(/[,;]\s*/)) {
          b = b.replace(/\(.*?\)/g, "").toLowerCase().trim();
          if (b && !b.startsWith("http") && !b.startsWith("www") && !b.includes("manual validation") && !b.startsWith("row_")) {
            applied.add(b);
            if (b.includes(" - ")) {
              const base = b.split(" - ")[0].trim();
              if (base.length > 2) applied.add(base);
            }
            if (b.includes(",")) {
              const base = b.split(",")[0].trim();
              if (base.length > 2) applied.add(base);
            }
          }
        }
      }
    }
  }
}

const payloadJson = JSON.stringify({ appliedList: Array.from(applied) });
const code = `
const page = await attachBrowserTab("DC52311022F8FBE3B4734436D584D9F8");
const r = await page.evaluate(async (payload) => {
  const { appliedList } = payload;
  const appliedSet = new Set(appliedList.map(x => x.toLowerCase()));
  const container = document.querySelector(".scrollable-data-view-container");

  function isApplied(name) {
    if (!name) return true;
    const lower = name.toLowerCase().trim();
    if (appliedSet.has(lower)) return true;
    const baseDash = lower.split(" - ")[0].trim();
    if (appliedSet.has(baseDash)) return true;
    const baseComma = lower.split(",")[0].trim();
    if (appliedSet.has(baseComma)) return true;
    const baseCommaDash = baseComma.split(" - ")[0].trim();
    if (appliedSet.has(baseCommaDash)) return true;
    return false;
  }

  let unapplied = [];
  let totalScanned = 0;

  for (let s = 0; s < 15; s++) {
    const rows = Array.from(document.querySelectorAll(".table-row")).slice(1);
    totalScanned += rows.length;
    for (const row of rows) {
      const name = row.querySelector(".brands-name-cell .name")?.innerText?.trim();
      if (name && !isApplied(name)) {
        if (!unapplied.some(u => u.name === name)) {
          const rowText = row.innerText.replace(/\\n/g, " -- ");
          const isCompliant = !/crypto|bitcoin|mining|gamble|gambling|casino|betting|adult|vape/i.test(rowText);
          unapplied.push({ name, isCompliant });
        }
      }
    }
    if (unapplied.length >= 25) break;
    if (container) {
      container.scrollTop += 2200;
      container.dispatchEvent(new Event("scroll", { bubbles: true }));
      await new Promise(res => setTimeout(res, 800));
    }
  }
  return { totalScanned, unappliedCount: unapplied.length, unapplied };
}, ${payloadJson});
console.log(JSON.stringify(r, null, 2));
`;

const escaped = code.replace(/'/g, "'\\''");
const out = execSync(`aside repl '${escaped}'`, { encoding: "utf-8" });
console.log(out);
