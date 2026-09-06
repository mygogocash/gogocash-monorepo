import { execSync } from "child_process";
import fs from "fs";
import path from "path";

const PROGRESS_DOC = path.resolve("docs/ops/impact-bulk-apply-progress-2026-09-06.md");
const TAB_ID = "DC52311022F8FBE3B4734436D584D9F8";

// Remaining clean categories to sweep
const TARGET_CATEGORIES = [
  "Sports & Outdoor",
  "Jewelry & Watches",
  "Pet Supplies",
  "Transportation",
  "Vacations",
  "Apps",
  "B2B",
  "Automobiles & Auto Services",
  "Home Improvement",
  "Furniture & Home Decor",
  "Kitchen & Dining",
  "Accessories & Peripherals",
  "Gifts & Stationery",
  "Food & Beverages"
];

// 1. Extract already applied brand names from progress log
const applied = new Set();
let lastBatchIndex = 444;

if (fs.existsSync(PROGRESS_DOC)) {
  const content = fs.readFileSync(PROGRESS_DOC, "utf-8");
  for (const line of content.split("\n")) {
    if (line.startsWith("|") && !line.startsWith("| UTC") && !line.startsWith("| ---")) {
      const parts = line.split("|").map(p => p.trim());
      if (parts.length >= 7) {
        const batchMatch = parts[2].match(/^(\d+)/);
        if (batchMatch) {
          const idx = parseInt(batchMatch[1], 10);
          if (idx > lastBatchIndex) lastBatchIndex = idx;
        }

        const notes = parts[6];
        if (notes) {
          const brands = notes.split(/[,;]\s*/);
          for (let b of brands) {
            b = b.replace(/\(.*?\)/g, "").toLowerCase().trim();
            if (b && !b.startsWith("http") && !b.startsWith("www") && !b.includes("manual validation")) {
              applied.add(b);
              const words = b.split(/\s+/).slice(0, 3).join(" ");
              if (words.length > 3) applied.add(words);
            }
          }
        }
      }
    }
  }
}

console.log(`[Sweeper] Loaded ${applied.size} applied name patterns | Starting at Batch #${lastBatchIndex + 1}`);

// Helper to run code in Aside tab
function runInAside(code) {
  const escaped = code.replace(/'/g, "'\\''");
  const fullCmd = `aside repl 'const page = await attachBrowserTab("${TAB_ID}"); ${escaped}'`;
  try {
    const raw = execSync(fullCmd, { encoding: "utf-8", timeout: 60000 });
    const lines = raw.trim().split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if (line.startsWith("{") && line.endsWith("}")) {
        return JSON.parse(line);
      }
    }
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start !== -1 && end !== -1 && end > start) {
      return JSON.parse(raw.substring(start, end + 1));
    }
    return { raw };
  } catch (err) {
    return { error: err.message };
  }
}

// 2. Iterate through categories
let totalSubmittedBatches = 0;
let totalBrandsApplied = 0;

for (let catIdx = 0; catIdx < TARGET_CATEGORIES.length; catIdx++) {
  const catName = TARGET_CATEGORIES[catIdx];
  console.log(`\n======================================================`);
  console.log(`[Category ${catIdx + 1}/${TARGET_CATEGORIES.length}] Sweeping: "${catName}"`);
  console.log(`======================================================`);

  // Step A: Switch category in filter
  const switchCode = `
const r = await page.evaluate(async (targetCat) => {
  // Wait for catSection to mount
  let catSection = null;
  for (let attempt = 0; attempt < 10; attempt++) {
    catSection = Array.from(document.querySelectorAll(".filter")).find(f => f.innerText.includes("Categories"));
    if (catSection) break;
    await new Promise(res => setTimeout(res, 500));
  }
  if (!catSection) return { error: "no_cat_section" };

  // Uncheck any currently checked category in chips
  const chips = Array.from(document.querySelectorAll(".chip"));
  const catChip = chips.find(c => c.innerText.includes("Categories:"));
  if (catChip) {
    const currentActiveName = catChip.innerText.replace("Categories:", "").trim();
    if (currentActiveName !== targetCat) {
      const activeLabel = Array.from(catSection.querySelectorAll("label, span")).find(l => l.innerText.trim() === currentActiveName);
      if (activeLabel) {
        activeLabel.click();
        await new Promise(res => setTimeout(res, 800));
      }
    }
  }

  // Check the target category if not already active
  const targetLabel = Array.from(catSection.querySelectorAll("label, span")).find(l => l.innerText.trim() === targetCat);
  if (!targetLabel) return { error: "category_not_found", targetCat };

  // check if chip already has targetCat
  const updatedChips = Array.from(document.querySelectorAll(".chip"));
  if (!updatedChips.some(c => c.innerText.includes(targetCat))) {
    targetLabel.click();
    await new Promise(res => setTimeout(res, 2000));
  }

  const rowCount = document.querySelectorAll(".table-row").length;
  return { status: "category_set", targetCat, rowCount };
}, "${catName}");
console.log(JSON.stringify(r));
`;

  const switchRes = runInAside(switchCode);
  if (switchRes.error) {
    console.log(`[Sweeper] Could not switch to category "${catName}":`, switchRes.error);
    continue;
  }

  console.log(`[Sweeper] Filter set to "${catName}". Loaded ${switchRes.rowCount} initial rows.`);

  // Step B: Apply up to 2 batches for this category
  for (let batchInCat = 1; batchInCat <= 2; batchInCat++) {
    const currentBatchNum = lastBatchIndex + 1;

    const payloadJson = JSON.stringify({
      appliedList: Array.from(applied)
    });

    const applyCode = `
const result = await page.evaluate(async (payload) => {
  const { appliedList } = payload;
  const appliedPatterns = appliedList.map(x => x.toLowerCase());
  const container = document.querySelector(".scrollable-data-view-container");

  document.querySelectorAll("input[type=\\"checkbox\\"]:checked").forEach(c => c.click());
  await new Promise(r => setTimeout(r, 150));

  function isApplied(name) {
    const lower = name.toLowerCase();
    return appliedPatterns.some(p => lower === p || lower.startsWith(p) || p.startsWith(lower));
  }

  let picked = [];
  let skipped = [];

  // Scan existing rows
  let rows = Array.from(document.querySelectorAll(".table-row")).slice(1);
  for (let i = 0; i < rows.length; i++) {
    if (picked.length >= 10) break;
    const r = rows[i];
    const text = r.innerText.replace(/\\n/g, " -- ");
    const nameEl = r.querySelector(".name");
    const brandName = nameEl ? nameEl.innerText.trim() : (text.split("--")[2]?.trim() || ("row_" + i));

    if (isApplied(brandName)) continue;

    if (/crypto|bitcoin|mining|gamble|gambling|casino|betting|adult|vape/i.test(text)) {
      skipped.push(brandName);
      appliedPatterns.push(brandName.toLowerCase());
      continue;
    }

    const toggler = r.querySelector("label");
    if (toggler) {
      toggler.click();
      picked.push(brandName);
      appliedPatterns.push(brandName.toLowerCase());
      await new Promise(res => setTimeout(res, 80));
    }
  }

  // If < 10, scroll once to append more rows
  if (picked.length < 10 && container) {
    container.scrollTop = container.scrollHeight;
    container.dispatchEvent(new Event("scroll", { bubbles: true }));
    await new Promise(res => setTimeout(res, 1200));

    rows = Array.from(document.querySelectorAll(".table-row")).slice(1);
    for (let i = 0; i < rows.length; i++) {
      if (picked.length >= 10) break;
      const r = rows[i];
      const text = r.innerText.replace(/\\n/g, " -- ");
      const nameEl = r.querySelector(".name");
      const brandName = nameEl ? nameEl.innerText.trim() : (text.split("--")[2]?.trim() || ("row_" + i));

      if (isApplied(brandName)) continue;

      if (/crypto|bitcoin|mining|gamble|gambling|casino|betting|adult|vape/i.test(text)) {
        skipped.push(brandName);
        appliedPatterns.push(brandName.toLowerCase());
        continue;
      }

      const toggler = r.querySelector("label");
      if (toggler) {
        toggler.click();
        picked.push(brandName);
        appliedPatterns.push(brandName.toLowerCase());
        await new Promise(res => setTimeout(res, 80));
      }
    }
  }

  if (picked.length === 0) {
    return { status: "no_more_brands", skipped };
  }

  await new Promise(r => setTimeout(r, 300));
  const bulk = document.querySelector(".bulk-actions");
  const applyBtn = bulk ? Array.from(bulk.querySelectorAll("button")).find(b => b.innerText.trim() === "Apply") : null;
  if (!applyBtn || applyBtn.disabled) {
    return { status: "apply_disabled", picked, skipped };
  }

  applyBtn.click();
  await new Promise(r => setTimeout(r, 800));

  const submitBtn = Array.from(document.querySelectorAll("button")).find(b => b.innerText.includes("Apply to Selected Brands"));
  if (!submitBtn) {
    return { status: "no_submit_btn", picked, skipped };
  }

  setTimeout(() => submitBtn.click(), 50);

  return { status: "submitted", picked, skipped };
}, ${payloadJson});
console.log(JSON.stringify(result));
`;

    const applyRes = runInAside(applyCode);

    if (applyRes.status === "submitted") {
      lastBatchIndex++;
      totalSubmittedBatches++;
      totalBrandsApplied += applyRes.picked.length;

      console.log(`[Sweeper] Batch #${lastBatchIndex} (${catName}) SUBMITTED ${applyRes.picked.length} brands:`, applyRes.picked.join(", "));

      for (const p of applyRes.picked) {
        applied.add(p.toLowerCase());
        const words = p.toLowerCase().split(/\s+/).slice(0, 3).join(" ");
        if (words.length > 3) applied.add(words);
      }

      const nowUtc = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
      const logLine = `| ${nowUtc} | ${lastBatchIndex} (All Brands - ${catName}) | ${applyRes.picked.length} | ${applyRes.skipped?.length || 0} | OK | ${applyRes.picked.join(", ")} |\n`;
      fs.appendFileSync(PROGRESS_DOC, logLine);

      // wait for navigation
      execSync("sleep 4");
    } else {
      console.log(`[Sweeper] No further brands available in category "${catName}". Moving to next.`);
      break;
    }
  }
}

console.log(`\n======================================================`);
console.log(`[Sweeper] Finished sweeping all categories!`);
console.log(`[Sweeper] Batches submitted: ${totalSubmittedBatches} | Total Brands: ${totalBrandsApplied}`);
console.log(`======================================================`);
