import { execSync } from "child_process";
import fs from "fs";
import path from "path";

const PROGRESS_DOC = path.resolve("docs/ops/impact-bulk-apply-progress-2026-09-06.md");
const TAB_ID = "DC52311022F8FBE3B4734436D584D9F8";

// Target high-yield filter targets: Attribute filters & Regional filters
const SWEEP_TARGETS = [
  { section: "Brand Attributes", name: "Allows Deep Linking", batches: 3 },
  { section: "Brand Attributes", name: "Has Product Catalog", batches: 3 },
  { section: "Service Areas", name: "Hong Kong", batches: 2 },
  { section: "Service Areas", name: "Taiwan", batches: 2 },
  { section: "Service Areas", name: "Japan", batches: 2 },
  { section: "Service Areas", name: "Philippines", batches: 2 },
  { section: "Service Areas", name: "Indonesia", batches: 2 },
  { section: "Service Areas", name: "Australia", batches: 3 },
  { section: "Service Areas", name: "United Kingdom", batches: 3 },
  { section: "Service Areas", name: "Canada", batches: 3 },
  { section: "Service Areas", name: "United States", batches: 3 },
  { section: "Service Areas", name: "Germany", batches: 2 },
  { section: "Service Areas", name: "France", batches: 2 }
];

// 1. Extract already applied brand names from progress log
const applied = new Set();
let lastBatchIndex = 467;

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

let totalSubmittedBatches = 0;
let totalBrandsApplied = 0;

for (let targetIdx = 0; targetIdx < SWEEP_TARGETS.length; targetIdx++) {
  const target = SWEEP_TARGETS[targetIdx];
  console.log(`\n======================================================`);
  console.log(`[Filter ${targetIdx + 1}/${SWEEP_TARGETS.length}] Target: ${target.section} -> "${target.name}"`);
  console.log(`======================================================`);

  // Step A: Switch filter
  const switchPayload = JSON.stringify({ section: target.section, name: target.name });
  const switchCode = `
const r = await page.evaluate(async (payload) => {
  const { section, name } = payload;

  // Clear non-eligibility chips
  const chips = Array.from(document.querySelectorAll(".chip"));
  for (const c of chips) {
    if (!c.innerText.includes("Eligibility")) {
      const closeSpan = c.querySelectorAll("span")[1];
      // find in sidebar and uncheck
      const parts = c.innerText.split(":");
      if (parts.length >= 2) {
        const filterVal = parts[1].trim();
        const label = Array.from(document.querySelectorAll(".filter label, .filter span")).find(l => l.innerText.trim() === filterVal);
        if (label) {
          label.click();
          await new Promise(res => setTimeout(res, 500));
        }
      }
    }
  }

  // Find target section
  let targetSection = null;
  for (let attempt = 0; attempt < 10; attempt++) {
    targetSection = Array.from(document.querySelectorAll(".filter")).find(f => f.innerText.includes(section));
    if (targetSection) break;
    await new Promise(res => setTimeout(res, 500));
  }
  if (!targetSection) return { error: "section_not_found", section };

  const targetLabel = Array.from(targetSection.querySelectorAll("label, span")).find(l => l.innerText.trim() === name);
  if (!targetLabel) return { error: "filter_option_not_found", name };

  // Check if not already active
  const updatedChips = Array.from(document.querySelectorAll(".chip"));
  if (!updatedChips.some(c => c.innerText.includes(name))) {
    targetLabel.click();
    await new Promise(res => setTimeout(res, 2000));
  }

  return { status: "filter_set", section, name, rowCount: document.querySelectorAll(".table-row").length };
}, ${switchPayload});
console.log(JSON.stringify(r));
`;

  const switchRes = runInAside(switchCode);
  if (switchRes.error) {
    console.log(`[Sweeper] Could not set filter "${target.name}":`, switchRes.error);
    continue;
  }

  console.log(`[Sweeper] Filter set to "${target.name}". Loaded initial rows: ${switchRes.rowCount}`);

  // Step B: Run batches for this filter
  for (let b = 1; b <= target.batches; b++) {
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

      console.log(`[Sweeper] Batch #${lastBatchIndex} (${target.name}) SUBMITTED ${applyRes.picked.length} brands:`, applyRes.picked.join(", "));

      for (const p of applyRes.picked) {
        applied.add(p.toLowerCase());
        const words = p.toLowerCase().split(/\s+/).slice(0, 3).join(" ");
        if (words.length > 3) applied.add(words);
      }

      const nowUtc = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
      const logLine = `| ${nowUtc} | ${lastBatchIndex} (All Brands - ${target.name}) | ${applyRes.picked.length} | ${applyRes.skipped?.length || 0} | OK | ${applyRes.picked.join(", ")} |\n`;
      fs.appendFileSync(PROGRESS_DOC, logLine);

      // wait for navigation
      execSync("sleep 4");
    } else {
      console.log(`[Sweeper] No further brands available for "${target.name}". Moving to next filter.`);
      break;
    }
  }
}

console.log(`\n======================================================`);
console.log(`[Sweeper] Finished sweeping all targets!`);
console.log(`[Sweeper] Batches submitted: ${totalSubmittedBatches} | Total Brands: ${totalBrandsApplied}`);
console.log(`======================================================`);
