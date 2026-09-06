import { execSync } from "child_process";
import fs from "fs";
import path from "path";

const PROGRESS_DOC = path.resolve("docs/ops/impact-bulk-apply-progress-2026-09-06.md");
const TAB_ID = "DC52311022F8FBE3B4734436D584D9F8";

// 1. Build list of targets to sweep
const BRAND_ATTRIBUTES = [
  "Has Unique Promo Code Tracking",
  "Open to Influencers",
  "Open to Placements"
];

const CATEGORIES = [
  "Accessories & Services",
  "Auctions",
  "Books & Newsstand",
  "CDN Service",
  "Career",
  "Charitable Causes",
  "College",
  "Credit Cards, Reporting & Repair",
  "Disaster Relief",
  "Fall",
  "Games",
  "Gaming",
  "Images",
  "Insurance",
  "Legal",
  "Loans & Financial Services",
  "Luxury",
  "Online Dating",
  "Party & Party Supplies",
  "Patio & Garden",
  "Pet Services",
  "Real Estate",
  "Recreational Vehicles",
  "Romance",
  "Specialty Sizes",
  "Sports & Exercise Equipment",
  "Sports Apparel & Accessories",
  "Spring",
  "Summer",
  "Tax",
  "Templates, Fonts, Add-ons & more",
  "Textbooks & Supplies",
  "Themes, Code, Graphics, Video & more",
  "Website Hosting",
  "Wine & Spirits",
  "Winter"
];

// All remaining Service Areas (excluding already swept ones)
const ALL_SERVICE_AREAS = [
  "Afghanistan", "Albania", "Algeria", "American Samoa", "Angola", "Anguilla", "Antarctica",
  "Antigua and Barbuda", "Argentina", "Armenia", "Aruba", "Austria", "Azerbaijan", "Bahrain",
  "Bangladesh", "Barbados", "Belarus", "Belgium", "Belize", "Benin", "Bermuda", "Bhutan",
  "Bolivia", "Bosnia and Herzegovina", "Botswana", "British Indian Ocean Territory",
  "Brunei Darussalam", "Bulgaria", "Burkina Faso", "Burundi", "Cameroon", "Cape Verde",
  "Cayman Islands", "Central African Republic", "Chad", "China", "Christmas Island",
  "Cocos Islands", "Colombia", "Comoros", "Congo", "Congo, The Democratic Republic of the",
  "Cook Islands", "Costa Rica", "Cote d'Ivoire", "Croatia", "Cuba", "Denmark", "Djibouti",
  "Dominica", "Dominican Republic", "Ecuador", "Egypt", "El Salvador", "Equatorial Guinea",
  "Eritrea", "Estonia", "Ethiopia", "Falkland Islands", "Faroe Islands", "Fiji", "Finland",
  "French Guiana", "French Polynesia", "French Southern Territories", "Gabon", "Gambia",
  "Georgia", "Ghana", "Gibraltar", "Greece", "Greenland", "Grenada", "Guadeloupe", "Guam",
  "Guatemala", "Guernsey", "Guinea", "Guinea-Bissau", "Guyana", "Haiti",
  "Holy See (Vatican City State)", "Honduras", "Hungary", "Iceland", "Iran, Islamic Republic of",
  "Iraq", "Israel", "Jamaica", "Jordan", "Kazakhstan", "Kiribati", "Kosovo", "Kuwait",
  "Kyrgyzstan", "Lao, People's Democratic Republic", "Latvia", "Lebanon", "Lesotho", "Liberia",
  "Libyan Arab Jamahiriya", "Liechtenstein", "Luxembourg",
  "Macedonia, The Former Yugoslav Republic of", "Madagascar", "Malawi", "Maldives", "Mali",
  "Malta", "Marshall Islands", "Martinique", "Mauritania", "Mauritius", "Mayotte",
  "Micronesia, Federated States of", "Mongolia", "Montenegro", "Montserrat", "Morocco",
  "Mozambique", "Myanmar", "Namibia", "Nauru", "Nepal", "Netherlands", "Curacao",
  "New Caledonia", "Nicaragua", "Niger", "Nigeria", "Niue", "Norfolk Island",
  "Korea, Democratic People's Republic of", "Northern Mariana Islands", "Oman", "Pakistan",
  "Palau", "Palestinian Territory", "Panama", "Papua New Guinea", "Paraguay", "Peru",
  "Philippines", "Pitcairn", "Portugal", "Réunion", "Russian Federation", "Rwanda",
  "Saint Helena", "Saint Kitts and Nevis", "Saint Lucia", "Saint Pierre and Miquelon",
  "Saint Vincent and the Grenadines", "Samoa", "San Marino", "Sao Tome and Principe",
  "Senegal", "Serbia", "Seychelles", "Sierra Leone", "Slovakia", "Slovenia", "Solomon Islands",
  "Somalia", "Sri Lanka", "Sudan", "Suriname", "Svalbard and Jan Mayen", "Swaziland",
  "Sweden", "Syrian Arab Republic", "Tajikistan", "Tanzania, United Republic of",
  "Timor-Leste", "Togo", "Tokelau", "Tonga", "Trinidad and Tobago", "Tunisia", "Turkey",
  "Turkmenistan", "Turks and Caicos Islands", "Tuvalu", "Ukraine", "Uruguay", "Uzbekistan",
  "Vanuatu", "Venezuela", "Virgin Islands, British", "Virgin Islands, U.S.", "Wallis and Futuna",
  "Western Sahara", "Yemen", "Zambia", "Zimbabwe"
];

// 2. Parse progress log to extract already-swept labels & applied brand patterns
const appliedPatterns = new Set();
const sweptLabels = new Set();
let lastBatchIndex = 670;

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

        const labelMatch = parts[2].match(/All Brands - (.*?)\)/);
        if (labelMatch) sweptLabels.add(labelMatch[1].trim());

        const notes = parts[6];
        if (notes) {
          const brands = notes.split(/[,;]\s*/);
          for (let b of brands) {
            b = b.replace(/\(.*?\)/g, "").toLowerCase().trim();
            if (b && !b.startsWith("http") && !b.startsWith("www") && !b.includes("manual validation") && !b.startsWith("row_")) {
              appliedPatterns.add(b);
              if (b.includes(" - ")) {
                const base = b.split(" - ")[0].trim();
                if (base.length > 2) appliedPatterns.add(base);
              }
            }
          }
        }
      }
    }
  }
}

// Filter Service Areas to only genuinely unswept ones
const unsweptServiceAreas = ALL_SERVICE_AREAS.filter(c => !sweptLabels.has(c));

// Assemble Master Work Queue
const WORK_QUEUE = [
  ...BRAND_ATTRIBUTES.map(attr => ({ section: "Brand Attributes", label: attr })),
  ...CATEGORIES.map(cat => ({ section: "Categories", label: cat })),
  ...unsweptServiceAreas.map(sa => ({ section: "Service Areas", label: sa }))
];

console.log("======================================================");
console.log(`[Total Coverage Sweeper] Loaded ${appliedPatterns.size} brand patterns.`);
console.log(`[Total Coverage Sweeper] Resuming at Batch #${lastBatchIndex + 1}`);
console.log(`[Total Coverage Sweeper] Work Queue Items: ${WORK_QUEUE.length}`);
console.log(`  - Brand Attributes: ${BRAND_ATTRIBUTES.length}`);
console.log(`  - Categories: ${CATEGORIES.length}`);
console.log(`  - Service Areas: ${unsweptServiceAreas.length}`);
console.log("======================================================\n");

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

for (let itemIdx = 0; itemIdx < WORK_QUEUE.length; itemIdx++) {
  const item = WORK_QUEUE[itemIdx];
  console.log(`\n------------------------------------------------------`);
  console.log(`[Item ${itemIdx + 1}/${WORK_QUEUE.length}] Section: "${item.section}" | Option: "${item.label}"`);
  console.log(`------------------------------------------------------`);

  // Step 1: Switch Filter in Browser
  const switchPayload = JSON.stringify({ sectionTitle: item.section, optionName: item.label });
  const switchCode = `
const r = await page.evaluate(async (payload) => {
  const { sectionTitle, optionName } = payload;

  // A. Uncheck all currently checked checkboxes
  const checked = Array.from(document.querySelectorAll("input[type=\\"checkbox\\"]:checked"));
  for (const c of checked) {
    const toggler = c.closest("label") || c;
    toggler.click();
  }
  await new Promise(res => setTimeout(res, 150));

  // B. Poll for sidebar filters to mount
  let sections = Array.from(document.querySelectorAll(".filter"));
  for (let retry = 0; retry < 10; retry++) {
    if (sections.length >= 3) break;
    await new Promise(res => setTimeout(res, 400));
    sections = Array.from(document.querySelectorAll(".filter"));
  }
  if (sections.length === 0) return { error: "no_filters_found" };

  // C. Clear non-eligibility chips
  const chips = Array.from(document.querySelectorAll(".chip"));
  for (const c of chips) {
    if (!c.innerText.includes("Eligibility")) {
      const svg = c.querySelector("svg");
      if (svg) {
        svg.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        await new Promise(res => setTimeout(res, 150));
      }
    }
  }

  // D. Find target section
  const sec = sections.find(s => {
    const titleEl = s.querySelector("div.label, h4, h3");
    return titleEl && titleEl.innerText.trim().toLowerCase().includes(sectionTitle.toLowerCase());
  });
  if (!sec) return { error: "section_not_found", sectionTitle };

  // E. Find option
  const options = Array.from(sec.querySelectorAll(".option span.label"));
  const opt = options.find(o => o.innerText.trim().toLowerCase() === optionName.toLowerCase());
  if (!opt) return { error: "option_not_found", optionName };

  // F. Click option if not already active
  const currentChips = Array.from(document.querySelectorAll(".chip")).map(c => c.innerText.trim());
  if (!currentChips.some(c => c.toLowerCase().includes(optionName.toLowerCase()))) {
    opt.scrollIntoView({ block: "center" });
    opt.click();
  }

  // G. Wait for table rows to reload
  let rows = Array.from(document.querySelectorAll(".table-row")).slice(1);
  const startWait = Date.now();
  while (rows.length < 5 && (Date.now() - startWait < 4000)) {
    await new Promise(res => setTimeout(res, 350));
    rows = Array.from(document.querySelectorAll(".table-row")).slice(1);
  }

  const updatedChips = Array.from(document.querySelectorAll(".chip")).map(c => c.innerText.trim());
  return { status: "ok", activeChips: updatedChips, rowsCount: rows.length };
}, ${switchPayload});
console.log(JSON.stringify(r));
`;

  const switchRes = runInAside(switchCode);
  if (switchRes.error) {
    console.log(`[Coverage Sweeper] Switch skipped (${item.label}):`, switchRes.error);
    continue;
  }

  console.log(`[Coverage Sweeper] Active: [${switchRes.activeChips?.join(", ")}] | Initial rows: ${switchRes.rowsCount}`);

  // Step 2: Run Batches for this filter (up to 3 batches per filter)
  const maxBatchesForFilter = 3;

  for (let b = 1; b <= maxBatchesForFilter; b++) {
    const payloadJson = JSON.stringify({
      appliedList: Array.from(appliedPatterns)
    });

    const applyCode = `
const result = await page.evaluate(async (payload) => {
  const { appliedList } = payload;
  const appliedSet = new Set(appliedList.map(x => x.toLowerCase()));
  const container = document.querySelector(".scrollable-data-view-container");

  // Step A: Ensure rows loaded
  let rows = Array.from(document.querySelectorAll(".table-row")).slice(1);
  let startWait = Date.now();
  while (rows.length < 5 && (Date.now() - startWait < 4000)) {
    await new Promise(r => setTimeout(r, 350));
    rows = Array.from(document.querySelectorAll(".table-row")).slice(1);
  }

  // Ensure 0 checkboxes checked initially
  const checkedBoxes = Array.from(document.querySelectorAll("input[type=\\"checkbox\\"]:checked"));
  for (const c of checkedBoxes) {
    const toggler = c.closest("label") || c;
    toggler.click();
  }
  await new Promise(r => setTimeout(r, 150));

  function isApplied(name, domain) {
    if (!name) return true;
    const lower = name.toLowerCase().trim();
    if (appliedSet.has(lower)) return true;
    const baseDash = lower.split(" - ")[0].trim();
    if (appliedSet.has(baseDash)) return true;
    const baseComma = lower.split(",")[0].trim();
    if (appliedSet.has(baseComma)) return true;
    const baseCommaDash = baseComma.split(" - ")[0].trim();
    if (appliedSet.has(baseCommaDash)) return true;
    if (domain && appliedSet.has(domain.toLowerCase())) return true;
    return false;
  }

  let picked = [];
  let skipped = [];

  // Pass 1: Scan currently mounted rows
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
    await new Promise(res => setTimeout(res, 1200));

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

      console.log(`[Coverage Sweeper] [Batch #${lastBatchIndex}] (${item.label}) Applied ${applyRes.picked.length} brands:`, applyRes.picked.join(", "));

      for (const p of applyRes.picked) {
        appliedPatterns.add(p.toLowerCase());
        if (p.includes(" - ")) {
          const base = p.split(" - ")[0].trim();
          if (base.length > 2) appliedPatterns.add(base.toLowerCase());
        }
        if (p.includes(",")) {
          const baseComma = p.split(",")[0].trim();
          if (baseComma.length > 2) appliedPatterns.add(baseComma.toLowerCase());
        }
      }

      const nowUtc = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
      const logLine = `| ${nowUtc} | ${lastBatchIndex} (All Brands - ${item.label}) | ${applyRes.picked.length} | ${applyRes.skipped?.length || 0} | OK | ${applyRes.picked.join(", ")} |\n`;
      fs.appendFileSync(PROGRESS_DOC, logLine);

      // Sleep 5s for Impact API processing
      execSync("sleep 5");
    } else {
      console.log(`[Coverage Sweeper] Finished option "${item.label}" (Status: ${applyRes.status}). Moving to next.`);
      break;
    }
  }
}

console.log(`\n======================================================`);
console.log(`[Coverage Sweeper] Master run completed!`);
console.log(`[Coverage Sweeper] Batches submitted: ${totalBatchesSubmitted}`);
console.log(`[Coverage Sweeper] Total brands applied: ${totalBrandsApplied}`);
console.log(`======================================================\n`);
