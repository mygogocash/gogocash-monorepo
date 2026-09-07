import { execSync } from "child_process";
import fs from "fs";
import path from "path";

const PROGRESS_DOC = path.resolve("docs/ops/impact-bulk-apply-progress-2026-09-06.md");
const TAB_ID = "DC52311022F8FBE3B4734436D584D9F8";

// Parse CLI arguments
const args = process.argv.slice(2);
const batchesArg = args.find(a => a.startsWith("--batches="));
const maxBatches = batchesArg ? parseInt(batchesArg.split("=")[1], 10) : 5;
const dryRun = args.includes("--dry-run");

console.log(`[Runner] Starting All Brands batch apply | batches: ${maxBatches} | dryRun: ${dryRun}`);

// 1. Determine last batch index and extract applied brands
const applied = new Set();
let lastBatchIndex = 368;

if (fs.existsSync(PROGRESS_DOC)) {
  const content = fs.readFileSync(PROGRESS_DOC, "utf-8");
  for (const line of content.split("\n")) {
    if (line.startsWith("|") && !line.startsWith("| UTC") && !line.startsWith("| ---")) {
      const parts = line.split("|").map(p => p.trim());
      if (parts.length >= 7) {
        // Match batch index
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
              // Also add first 2 words for broad matching
              const words = b.split(/\s+/).slice(0, 3).join(" ");
              if (words.length > 3) applied.add(words);
            }
          }
        }
      }
    }
  }
}

console.log(`[Runner] Next batch index: ${lastBatchIndex + 1} | Loaded ${applied.size} applied name patterns.`);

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

let completed = 0;

for (let b = 1; b <= maxBatches; b++) {
  const currentBatchNum = lastBatchIndex + b;
  console.log(`\n========================================`);
  console.log(`[Batch ${b}/${maxBatches}] Applying Batch #${currentBatchNum}...`);
  console.log(`========================================`);

  const payloadJson = JSON.stringify({
    appliedList: Array.from(applied),
    isDryRun: dryRun
  });

  const browserCode = `
const result = await page.evaluate(async (payload) => {
  const { appliedList, isDryRun } = payload;
  const appliedPatterns = appliedList.map(x => x.toLowerCase());
  const container = document.querySelector(".scrollable-data-view-container");

  // Uncheck any checked
  document.querySelectorAll("input[type=\\"checkbox\\"]:checked").forEach(c => c.click());
  await new Promise(r => setTimeout(r, 200));

  // Quick scroll to append rows if row count < 250
  if (container && document.querySelectorAll(".table-row").length < 250) {
    for (let s = 0; s < 3; s++) {
      container.scrollTop = container.scrollHeight;
      container.dispatchEvent(new Event("scroll", { bubbles: true }));
      await new Promise(r => setTimeout(r, 600));
    }
  }

  const rows = Array.from(document.querySelectorAll(".table-row")).slice(1);
  let picked = [];
  let skipped = [];

  function isApplied(name) {
    const lower = name.toLowerCase();
    return appliedPatterns.some(p => lower === p || lower.startsWith(p) || p.startsWith(lower));
  }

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
      if (!isDryRun) {
        toggler.click();
        await new Promise(res => setTimeout(res, 80));
      }
      picked.push(brandName);
      appliedPatterns.push(brandName.toLowerCase());
    }
  }

  if (picked.length === 0) {
    return { status: "no_more_brands", skipped };
  }

  if (isDryRun) {
    return { status: "dry_run", picked, skipped };
  }

  await new Promise(r => setTimeout(r, 400));
  const bulk = document.querySelector(".bulk-actions");
  const applyBtn = bulk ? Array.from(bulk.querySelectorAll("button")).find(b => b.innerText.trim() === "Apply") : null;
  if (!applyBtn || applyBtn.disabled) {
    return { status: "apply_disabled", picked, skipped };
  }

  applyBtn.click();
  await new Promise(r => setTimeout(r, 1000));

  const submitBtn = Array.from(document.querySelectorAll("button")).find(b => b.innerText.includes("Apply to Selected Brands"));
  if (!submitBtn) {
    return { status: "no_submit_btn", picked, skipped };
  }

  // Fire submit asynchronously so page.evaluate returns before navigation unloads the context
  setTimeout(() => {
    submitBtn.click();
  }, 50);

  return {
    status: "submitted",
    picked,
    skipped
  };
}, ${payloadJson});
console.log(JSON.stringify(result));
`;

  const res = runInAside(browserCode);

  if (res.error) {
    console.error(`[Runner] Error in batch ${currentBatchNum}:`, res.error);
    break;
  }

  if (res.status === "submitted" || res.status === "dry_run") {
    console.log(`[Runner] SUCCESS: ${res.picked.length} brands:`, res.picked.join(", "));
    if (res.skipped?.length) {
      console.log(`[Runner] Skipped compliance (${res.skipped.length}):`, res.skipped.join(", "));
    }

    // Add to in-memory set
    for (const p of res.picked) {
      applied.add(p.toLowerCase());
      const words = p.toLowerCase().split(/\s+/).slice(0, 3).join(" ");
      if (words.length > 3) applied.add(words);
    }

    // Append to progress doc
    if (res.status === "submitted") {
      const nowUtc = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
      const logLine = `| ${nowUtc} | ${currentBatchNum} (All Brands) | ${res.picked.length} | ${res.skipped?.length || 0} | OK | ${res.picked.join(", ")} |\n`;
      fs.appendFileSync(PROGRESS_DOC, logLine);
      console.log(`[Runner] Logged to ${path.basename(PROGRESS_DOC)}`);
    }

    completed++;
  } else {
    console.log(`[Runner] Unexpected response:`, res);
    break;
  }

  if (b < maxBatches) {
    console.log(`[Runner] Waiting 4s for navigation to settle...`);
    execSync("sleep 4");
  }
}

console.log(`\n========================================`);
console.log(`[Runner] Complete! Finished ${completed}/${maxBatches} batches.`);
console.log(`========================================`);
