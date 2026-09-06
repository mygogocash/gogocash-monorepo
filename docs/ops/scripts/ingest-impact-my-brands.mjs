import fs from "fs";
import path from "path";

const CSV_PATH = path.resolve("docs/ops/exports/impact-my-brands-2026-09-06.csv");
const SEED_OUTPUT_PATH = path.resolve("docs/ops/exports/impact-active-offers-seed-2026-09-06.json");

if (!fs.existsSync(CSV_PATH)) {
  console.error(`CSV file not found at ${CSV_PATH}`);
  process.exit(1);
}

const csvText = fs.readFileSync(CSV_PATH, "utf-8");

// RFC-compliant CSV parser handling quoted multi-line fields
function parseCSV(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const next = text[i + 1];
    if (char === "\"" && inQuotes && next === "\"") {
      field += "\"";
      i++;
    } else if (char === "\"") {
      inQuotes = !inQuotes;
    } else if (char === "," && !inQuotes) {
      row.push(field.trim());
      field = "";
    } else if ((char === "\r" || char === "\n") && !inQuotes) {
      if (char === "\r" && next === "\n") i++;
      row.push(field.trim());
      field = "";
      if (row.length > 1) rows.push(row);
      row = [];
    } else {
      field += char;
    }
  }
  if (field || row.length) {
    row.push(field.trim());
    if (row.length > 1) rows.push(row);
  }
  return rows;
}

const parsed = parseCSV(csvText);
const header = parsed[0];
const dataRows = parsed.slice(1);

console.log(`[Impact Ingestion] Read ${dataRows.length} rows from ${CSV_PATH}`);

// Parse payout percentage or amount
function parsePayoutRate(payoutText) {
  if (!payoutText) return { minRate: 0, maxRate: 0, rateLabel: "0%" };
  const percentMatch = payoutText.match(/(\d+(?:\.\d+)?)\s*%\s*(?:-\s*(\d+(?:\.\d+)?)\s*%)?/);
  if (percentMatch) {
    const min = parseFloat(percentMatch[1]);
    const max = percentMatch[2] ? parseFloat(percentMatch[2]) : min;
    return {
      minRate: min,
      maxRate: max,
      rateLabel: min === max ? `${min}%` : `${min}% - ${max}%`
    };
  }
  const dollarMatch = payoutText.match(/\$\s*(\d+(?:\.\d+)?)/);
  if (dollarMatch) {
    const amt = parseFloat(dollarMatch[1]);
    return { minRate: amt, maxRate: amt, rateLabel: `$${amt}` };
  }
  return { minRate: 0, maxRate: 0, rateLabel: payoutText.substring(0, 30) };
}

const activeOffers = [];

for (const r of dataRows) {
  const [advertiserUrl, category, programIdStr, programName, contractStatus, trackingLink, allowsDeepLinkingStr, payout] = r;

  if (contractStatus !== "Active") continue;

  const programId = parseInt(programIdStr, 10);
  if (!programId) continue;

  const { minRate, maxRate, rateLabel } = parsePayoutRate(payout);

  const offerDoc = {
    offer_id: programId,
    merchant_id: programId,
    name: programName,
    source: "impact",
    status: "approved",
    is_active: true,
    url: advertiserUrl,
    category_name: category || "General",
    tracking_link: trackingLink,
    allows_deep_linking: allowsDeepLinkingStr?.toLowerCase() === "true",
    raw_payout: payout,
    cashback_rate: rateLabel,
    min_rate_percent: minRate,
    max_rate_percent: maxRate,
    currency: "USD",
    ingested_at: new Date().toISOString()
  };

  activeOffers.push(offerDoc);
}

fs.writeFileSync(SEED_OUTPUT_PATH, JSON.stringify(activeOffers, null, 2));

console.log(`[Impact Ingestion] Extracted ${activeOffers.length} Active merchant offers.`);
console.log(`[Impact Ingestion] Seed artifact saved to: ${SEED_OUTPUT_PATH}`);
console.log(`[Impact Ingestion] Sample offer document:`);
console.log(JSON.stringify(activeOffers[0], null, 2));
