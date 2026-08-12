#!/usr/bin/env node
/**
 * Regenerates apps/app/src/data/thaiPostalCodes.json from the upstream
 * MIT-licensed dataset.
 *
 *   node scripts/generate-thai-postal-data.mjs
 *
 * Source: https://github.com/thailand-geography-data/thailand-geography-json
 * Licence: MIT (commercial use permitted; the licence and provenance are
 * recorded in the generated file's `_meta` block).
 *
 * The upstream files total ~1.8 MB. We ship ~64 KB: postcode -> district codes,
 * plus province/district names in English and Thai. Subdistricts are dropped —
 * the profile form only resolves province ("State") and district ("City").
 *
 * Note on correctness: a Thai postcode may span several districts, and eight of
 * them span two PROVINCES (e.g. 83000 covers Mueang Phuket in Phuket and Ko Yao
 * in Phangnga, which is served by the Phuket post office). The generated shape
 * keeps every candidate district so the lookup can report ambiguity instead of
 * silently picking one.
 */
import { writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SOURCE_REVISION = "b8b3fb91c7df1129ff5b43cb46f7fcffadd2156b";
const BASE =
  `https://raw.githubusercontent.com/thailand-geography-data/thailand-geography-json/${SOURCE_REVISION}/src`;

async function fetchJson(name) {
  const response = await fetch(`${BASE}/${name}.json`);
  if (!response.ok) {
    throw new Error(`Failed to fetch ${name}.json: HTTP ${response.status}`);
  }
  return response.json();
}

const [provinceRows, districtRows, subdistrictRows] = await Promise.all([
  fetchJson("provinces"),
  fetchJson("districts"),
  fetchJson("subdistricts"),
]);

const provinces = {};
for (const row of provinceRows) {
  provinces[row.provinceCode] = {
    en: row.provinceNameEn,
    th: row.provinceNameTh,
  };
}

const districts = {};
for (const row of districtRows) {
  districts[row.districtCode] = {
    en: row.districtNameEn,
    th: row.districtNameTh,
    p: row.provinceCode,
  };
}

const postcodes = {};
const add = (postalCode, districtCode) => {
  if (!postalCode) return;
  const key = String(postalCode);
  postcodes[key] ??= [];
  if (!postcodes[key].includes(districtCode)) postcodes[key].push(districtCode);
};
// Subdistricts carry the fullest postcode coverage; districts fill the gaps.
for (const row of subdistrictRows) add(row.postalCode, row.districtCode);
for (const row of districtRows) add(row.postalCode, row.districtCode);
for (const key of Object.keys(postcodes)) postcodes[key].sort((a, b) => a - b);

const output = {
  _meta: {
    source:
      `https://github.com/thailand-geography-data/thailand-geography-json/tree/${SOURCE_REVISION}`,
    sourceRevision: SOURCE_REVISION,
    license: "MIT",
    licenseFile: "apps/app/src/data/thaiPostalCodes.LICENSE.txt",
    note: "Trimmed to postcode -> district codes, plus province/district names (EN/TH). Regenerate with scripts/generate-thai-postal-data.mjs.",
    counts: {
      provinces: Object.keys(provinces).length,
      districts: Object.keys(districts).length,
      postcodes: Object.keys(postcodes).length,
    },
  },
  provinces,
  districts,
  postcodes,
};

const target = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../apps/app/src/data/thaiPostalCodes.json",
);
writeFileSync(target, JSON.stringify(output));
console.log(
  `Wrote ${target} (${(JSON.stringify(output).length / 1024).toFixed(1)} KB)`,
  output._meta.counts,
);
