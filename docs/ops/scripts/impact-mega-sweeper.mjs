import { execSync } from "child_process";
import fs from "fs";
import path from "path";

const PROGRESS_DOC = path.resolve("docs/ops/impact-bulk-apply-progress-2026-09-06.md");
const TAB_ID = "DC52311022F8FBE3B4734436D584D9F8";

// High-yield volume pipeline across key countries, categories & attributes
const SWEEP_PIPELINE = [
  // 1. Southeast Asia & Asia-Pacific (GoGoCash Core Region)
  { section: "Service Areas", name: "Thailand", maxBatches: 6 },
  { section: "Service Areas", name: "Singapore", maxBatches: 5 },
  { section: "Service Areas", name: "Malaysia", maxBatches: 5 },
  { section: "Service Areas", name: "Indonesia", maxBatches: 5 },
  { section: "Service Areas", name: "Philippines", maxBatches: 5 },
  { section: "Service Areas", name: "Vietnam", maxBatches: 5 },
  { section: "Service Areas", name: "Japan", maxBatches: 5 },
  { section: "Service Areas", name: "Korea, Republic of", maxBatches: 5 },
  { section: "Service Areas", name: "Taiwan", maxBatches: 5 },
  { section: "Service Areas", name: "Hong Kong", maxBatches: 5 },
  { section: "Service Areas", name: "Australia", maxBatches: 6 },
  { section: "Service Areas", name: "New Zealand", maxBatches: 5 },
  { section: "Service Areas", name: "India", maxBatches: 5 },

  // 2. High-Volume Global Western Hubs
  { section: "Service Areas", name: "United States", maxBatches: 8 },
  { section: "Service Areas", name: "United Kingdom", maxBatches: 6 },
  { section: "Service Areas", name: "Canada", maxBatches: 6 },
  { section: "Service Areas", name: "Germany", maxBatches: 5 },
  { section: "Service Areas", name: "France", maxBatches: 5 },
  { section: "Service Areas", name: "Italy", maxBatches: 5 },
  { section: "Service Areas", name: "Spain", maxBatches: 5 },
  { section: "Service Areas", name: "Netherlands", maxBatches: 5 },
  { section: "Service Areas", name: "Switzerland", maxBatches: 4 },
  { section: "Service Areas", name: "Sweden", maxBatches: 4 },
  { section: "Service Areas", name: "Norway", maxBatches: 4 },
  { section: "Service Areas", name: "Denmark", maxBatches: 4 },
  { section: "Service Areas", name: "Finland", maxBatches: 4 },
  { section: "Service Areas", name: "Ireland", maxBatches: 4 },
  { section: "Service Areas", name: "Belgium", maxBatches: 4 },
  { section: "Service Areas", name: "Austria", maxBatches: 4 },
  { section: "Service Areas", name: "Poland", maxBatches: 4 },
  { section: "Service Areas", name: "Portugal", maxBatches: 4 },

  // 3. Middle East & Americas
  { section: "Service Areas", name: "United Arab Emirates", maxBatches: 5 },
  { section: "Service Areas", name: "Saudi Arabia", maxBatches: 4 },
  { section: "Service Areas", name: "Brazil", maxBatches: 5 },
  { section: "Service Areas", name: "Mexico", maxBatches: 5 },
  { section: "Service Areas", name: "South Africa", maxBatches: 4 },
  { section: "Service Areas", name: "Turkey", maxBatches: 4 },
  { section: "Service Areas", name: "Israel", maxBatches: 4 },

  // 4. Strategic Attributes (Deep Volume)
  { section: "Brand Attributes", name: "Allows Deep Linking", maxBatches: 8 },
  { section: "Brand Attributes", name: "Has Product Catalog", maxBatches: 6 },
  { section: "Brand Attributes", name: "Has Unique Promo Code Tracking", maxBatches: 5 },
  { section: "Brand Attributes", name: "Sells on Amazon", maxBatches: 5 },
  { section: "Brand Attributes", name: "Open to Influencers", maxBatches: 5 },
  { section: "Brand Attributes", name: "Allows Trademark", maxBatches: 4 },
  { section: "Brand Attributes", name: "Pays out on gift cards", maxBatches: 4 },

  // 5. High-Volume Categories (Deep Tiers)
  { section: "Categories", name: "Apparel, Shoes & Accessories", maxBatches: 6 },
  { section: "Categories", name: "Consumer Electronics", maxBatches: 6 },
  { section: "Categories", name: "Health & Beauty", maxBatches: 6 },
  { section: "Categories", name: "Home & Garden", maxBatches: 5 },
  { section: "Categories", name: "Food & Beverages", maxBatches: 5 },
  { section: "Categories", name: "Software", maxBatches: 5 },
  { section: "Categories", name: "Sports & Outdoor", maxBatches: 5 },
  { section: "Categories", name: "Accommodations", maxBatches: 5 },
  { section: "Categories", name: "Shopping", maxBatches: 5 }
];

// 1. Extract applied brand names from progress log
const applied = new Set();
let lastBatchIndex = 611;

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
console.log(`[Mega Sweeper] Loaded ${applied.size} distinct brand patterns from log.`);
console.log(`[Mega Sweeper] Resuming at Batch #${lastBatchIndex + 1}`);
console.log(`[Mega Sweeper] Pipeline Targets: ${SWEEP_PIPELINE.length} clusters`);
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

let totalBatchesSubmitted = 0;
let totalBrandsApplied = 0;

for (let targetIdx = 0; targetIdx < SWEEP_PIPELINE.length; targetIdx++) {
  const target = SWEEP_PIPELINE[targetIdx];
  console.log(`\n------------------------------------------------------`);
  console.log(`[Sweep ${targetIdx + 1}/${SWEEP_PIPELINE.length}] Sector: "${target.section}" -> "${target.name}"`);
  console.log(`------------------------------------------------------`);

  // Step 1: Switch Filter in Browser
  const switchPayload = JSON.stringify({ sectionTitle: target.section, optionName: target.name });
  const switchCode = `
const r = await page.evaluate(async (payload) => {
  const { sectionTitle, optionName } = payload;

  // 1. Uncheck all currently checked checkboxes
  const checked = Array.from(document.querySelectorAll("input[type=\\"checkbox\\"]:checked"));
  for (const c of checked) {
    const toggler = c.closest("label") || c;
    toggler.click();
  }
  await new Promise(res => setTimeout(res, 200));

  // 2. Poll for sidebar filters to mount
  let sections = Array.from(document.querySelectorAll(".filter"));
  for (let retry = 0; retry < 12; retry++) {
    if (sections.length >= 3) break;
    await new Promise(res => setTimeout(res, 500));
    sections = Array.from(document.querySelectorAll(".filter"));
  }
  if (sections.length === 0) return { error: "no_filters_found" };

  // 3. Clear non-eligibility chips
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

  // 4. Find section
  const sec = sections.find(s => {
    const titleEl = s.querySelector("div.label, h4, h3");
    return titleEl && titleEl.innerText.trim().toLowerCase().includes(sectionTitle.toLowerCase());
  });
  if (!sec) return { error: "section_not_found", sectionTitle };

  // 5. Find option
  const options = Array.from(sec.querySelectorAll(".option span.label"));
  const opt = options.find(o => o.innerText.trim().toLowerCase() === optionName.toLowerCase());
  if (!opt) return { error: "option_not_found", optionName };

  // 6. Click option if not already active
  const currentChips = Array.from(document.querySelectorAll(".chip")).map(c => c.innerText.trim());
  if (!currentChips.some(c => c.toLowerCase().includes(optionName.toLowerCase()))) {
    opt.scrollIntoView({ block: "center" });
    opt.click();
  }

  // 7. Wait for table rows to reload (wait up to 5s for network fetch)
  let rows = Array.from(document.querySelectorAll(".table-row")).slice(1);
  const startWait = Date.now();
  while (rows.length < 5 && (Date.now() - startWait < 5000)) {
    await new Promise(res => setTimeout(res, 400));
    rows = Array.from(document.querySelectorAll(".table-row")).slice(1);
  }

  const updatedChips = Array.from(document.querySelectorAll(".chip")).map(c => c.innerText.trim());
  return { status: "ok", activeChips: updatedChips, rowsCount: rows.length };
}, ${switchPayload});
console.log(JSON.stringify(r));
`;

  const switchRes = runInAside(switchCode);
  if (switchRes.error) {
    console.log(`[Sweeper] Failed to activate target "${target.name}":`, switchRes.error);
    continue;
  }

  console.log(`[Sweeper] Active: [${switchRes.activeChips?.join(", ")}] | Initial rows: ${switchRes.rowsCount}`);

  // Step 2: Run Batches for this target
  for (let b = 1; b <= target.maxBatches; b++) {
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
  while (rows.length < 5 && (Date.now() - startWait < 5000)) {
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

  // Pass 2: If < 10, scroll down to mount more rows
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

  // Pass 3: If still < 10, scroll down one more time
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

      console.log(`[Mega Sweeper] [Batch #${lastBatchIndex}] (${target.name}) Applied ${applyRes.picked.length} brands:`, applyRes.picked.join(", "));

      for (const p of applyRes.picked) {
        applied.add(p.toLowerCase());
        if (p.includes(" - ")) {
          const base = p.split(" - ")[0].trim();
          if (base.length > 2) applied.add(base.toLowerCase());
        }
      }

      const nowUtc = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
      const logLine = `| ${nowUtc} | ${lastBatchIndex} (All Brands - ${target.name}) | ${applyRes.picked.length} | ${applyRes.skipped?.length || 0} | OK | ${applyRes.picked.join(", ")} |\n`;
      fs.appendFileSync(PROGRESS_DOC, logLine);

      // Sleep 5s for navigation
      execSync("sleep 5");
    } else {
      console.log(`[Mega Sweeper] Finished target "${target.name}" (Status: ${applyRes.status}). Moving to next.`);
      break;
    }
  }
}

console.log(`\n======================================================`);
console.log(`[Mega Sweeper] Run completed!`);
console.log(`[Mega Sweeper] Batches submitted: ${totalBatchesSubmitted}`);
console.log(`[Mega Sweeper] Total brands applied: ${totalBrandsApplied}`);
console.log(`======================================================\n`);
