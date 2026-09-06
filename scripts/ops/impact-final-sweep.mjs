import { execSync } from "child_process";
import fs from "fs";
import path from "path";

const PROGRESS_DOC = path.resolve("docs/ops/impact-bulk-apply-progress-2026-09-06.md");
const TAB_ID = "DC52311022F8FBE3B4734436D584D9F8";

// 1. Extract applied brand names from progress log
const applied = new Set();
let lastBatchIndex = 596;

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
            if (b && !b.startsWith("http") && !b.startsWith("www") && !b.includes("manual validation") && !b.startsWith("row_")) {
              applied.add(b);
              if (b.includes(" - ")) {
                const base = b.split(" - ")[0].trim();
                if (base.length > 2) applied.add(base);
              }
            }
          }
        }
      }
    }
  }
}

console.log(`======================================================`);
console.log(`[Final Sweeper] Loaded ${applied.size} distinct brand patterns from log.`);
console.log(`[Final Sweeper] Resuming at Batch #${lastBatchIndex + 1}`);
console.log(`[Final Sweeper] Goal: Sweep remaining ~128 eligible marketplace brands to 100% exhaustion`);
console.log(`======================================================\n`);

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

// Step 1: Ensure only Eligibility: Eligible to apply chip is active
const initCode = `
const r = await page.evaluate(async () => {
  const chips = Array.from(document.querySelectorAll(".chip"));
  for (const c of chips) {
    if (!c.innerText.includes("Eligibility")) {
      const svg = c.querySelector("svg");
      if (svg) {
        svg.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        await new Promise(res => setTimeout(res, 200));
      }
    }
  }
  return { chips: Array.from(document.querySelectorAll(".chip")).map(c => c.innerText.trim()) };
});
console.log(JSON.stringify(r));
`;
const initRes = runInAside(initCode);
console.log(`[Final Sweeper] Active chips:`, initRes.chips);

let totalBatchesSubmitted = 0;
let totalBrandsApplied = 0;

for (let batch = 1; batch <= 25; batch++) {
  const payloadJson = JSON.stringify({
    appliedList: Array.from(applied)
  });

  const applyCode = `
const result = await page.evaluate(async (payload) => {
  const { appliedList } = payload;
  const appliedSet = new Set(appliedList.map(x => x.toLowerCase()));
  const container = document.querySelector(".scrollable-data-view-container");

  // Step A: Ensure rows loaded
  let rows = Array.from(document.querySelectorAll(".table-row")).slice(1);
  let startWait = Date.now();
  while (rows.length < 2 && (Date.now() - startWait < 5000)) {
    await new Promise(r => setTimeout(r, 400));
    rows = Array.from(document.querySelectorAll(".table-row")).slice(1);
  }

  // Ensure 0 checkboxes checked initially
  const checkedBoxes = Array.from(document.querySelectorAll("input[type=\\"checkbox\\"]:checked"));
  for (const c of checkedBoxes) {
    const toggler = c.closest("label") || c;
    toggler.click();
  }
  await new Promise(r => setTimeout(r, 200));

  function isApplied(name, domain) {
    if (!name) return true;
    const lower = name.toLowerCase();
    if (appliedSet.has(lower)) return true;
    if (lower.includes(" - ")) {
      const base = lower.split(" - ")[0].trim();
      if (appliedSet.has(base)) return true;
    }
    if (domain && appliedSet.has(domain.toLowerCase())) return true;
    return false;
  }

  let picked = [];
  let skipped = [];

  // Pass 1: Scan current rows
  for (let i = 0; i < rows.length; i++) {
    if (picked.length >= 10) break;
    const r = rows[i];
    const nameEl = r.querySelector(".brands-name-cell .name");
    const domainEl = r.querySelector(".brands-name-cell .domain");
    const brandName = nameEl ? nameEl.innerText.trim() : null;
    const domain = domainEl ? domainEl.innerText.trim() : null;

    if (!brandName) continue;
    if (isApplied(brandName, domain)) continue;

    const rowText = r.innerText.replace(/\\n/g, " -- ");
    if (/crypto|bitcoin|mining|gamble|gambling|casino|betting|adult|vape/i.test(rowText)) {
      skipped.push(brandName);
      appliedSet.add(brandName.toLowerCase());
      continue;
    }

    const checkbox = r.querySelector("input[type=\\"checkbox\\"]");
    if (checkbox && checkbox.checked) continue;

    const toggler = r.querySelector("label");
    if (toggler) {
      toggler.click();
      picked.push(brandName);
      appliedSet.add(brandName.toLowerCase());
      await new Promise(res => setTimeout(res, 80));
    }
  }

  // Pass 2: If < 10, scroll down
  if (picked.length < 10 && container) {
    container.scrollTop = container.scrollHeight;
    container.dispatchEvent(new Event("scroll", { bubbles: true }));
    await new Promise(res => setTimeout(res, 1400));

    rows = Array.from(document.querySelectorAll(".table-row")).slice(1);
    for (let i = 0; i < rows.length; i++) {
      if (picked.length >= 10) break;
      const r = rows[i];
      const nameEl = r.querySelector(".brands-name-cell .name");
      const domainEl = r.querySelector(".brands-name-cell .domain");
      const brandName = nameEl ? nameEl.innerText.trim() : null;
      const domain = domainEl ? domainEl.innerText.trim() : null;

      if (!brandName) continue;
      if (isApplied(brandName, domain)) continue;

      const rowText = r.innerText.replace(/\\n/g, " -- ");
      if (/crypto|bitcoin|mining|gamble|gambling|casino|betting|adult|vape/i.test(rowText)) {
        skipped.push(brandName);
        appliedSet.add(brandName.toLowerCase());
        continue;
      }

      const checkbox = r.querySelector("input[type=\\"checkbox\\"]");
      if (checkbox && checkbox.checked) continue;

      const toggler = r.querySelector("label");
      if (toggler) {
        toggler.click();
        picked.push(brandName);
        appliedSet.add(brandName.toLowerCase());
        await new Promise(res => setTimeout(res, 80));
      }
    }
  }

  if (picked.length === 0) {
    return { status: "no_more_brands", skipped };
  }

  // Ensure checked count is <= 10
  let checkedCount = document.querySelectorAll("input[type=\\"checkbox\\"]:checked").length;
  while (checkedCount > 10) {
    const list = Array.from(document.querySelectorAll("input[type=\\"checkbox\\"]:checked"));
    const excess = list.pop();
    if (excess) {
      const toggler = excess.closest("label") || excess;
      toggler.click();
      picked.pop();
    }
    checkedCount = document.querySelectorAll("input[type=\\"checkbox\\"]:checked").length;
  }

  // Wait for Apply button to be enabled
  let bulk = document.querySelector(".bulk-actions");
  let applyBtn = bulk ? Array.from(bulk.querySelectorAll("button")).find(b => b.innerText.trim() === "Apply") : null;
  for (let retry = 0; retry < 5; retry++) {
    if (applyBtn && !applyBtn.disabled) break;
    await new Promise(r => setTimeout(r, 300));
    bulk = document.querySelector(".bulk-actions");
    applyBtn = bulk ? Array.from(bulk.querySelectorAll("button")).find(b => b.innerText.trim() === "Apply") : null;
  }

  if (!applyBtn || applyBtn.disabled) {
    return { status: "apply_disabled", picked, skipped, checkedCount };
  }

  applyBtn.click();
  await new Promise(r => setTimeout(r, 800));

  const submitBtn = Array.from(document.querySelectorAll("button")).find(b => b.innerText.includes("Apply to Selected Brands"));
  if (!submitBtn) {
    return { status: "no_submit_btn", picked, skipped };
  }

  // Async click to prevent CDP timeout
  setTimeout(() => submitBtn.click(), 50);

  return { status: "submitted", picked, skipped };
}, ${payloadJson});
console.log(JSON.stringify(result));
`;

  const applyRes = runInAside(applyCode);

  if (applyRes.status === "submitted") {
    lastBatchIndex++;
    totalBatchesSubmitted++;
    totalBrandsApplied += applyRes.picked.length;

    console.log(`[Final Sweeper] [Batch #${lastBatchIndex}] Applied ${applyRes.picked.length} brands:`, applyRes.picked.join(", "));

    for (const p of applyRes.picked) {
      applied.add(p.toLowerCase());
      if (p.includes(" - ")) {
        const base = p.split(" - ")[0].trim();
        if (base.length > 2) applied.add(base.toLowerCase());
      }
    }

    const nowUtc = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    const logLine = `| ${nowUtc} | ${lastBatchIndex} (All Brands - Exhaustion Sweep) | ${applyRes.picked.length} | ${applyRes.skipped?.length || 0} | OK | ${applyRes.picked.join(", ")} |\n`;
    fs.appendFileSync(PROGRESS_DOC, logLine);

    // Sleep 5s for navigation
    execSync("sleep 5");
  } else {
    console.log(`[Final Sweeper] Reached end of eligible marketplace (Status: ${applyRes.status})!`);
    break;
  }
}

console.log(`\n======================================================`);
console.log(`[Final Sweeper] Finished final exhaustion sweep!`);
console.log(`[Final Sweeper] Batches submitted: ${totalBatchesSubmitted}`);
console.log(`[Final Sweeper] Total brands applied: ${totalBrandsApplied}`);
console.log(`======================================================\n`);
