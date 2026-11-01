#!/usr/bin/env node
/**
 * Daily merged-PR sampler (read-only).
 *
 * Lists merges from the last 24h, picks about 5 weighted by risk tier, and
 * writes a draft sample review stub under knowledge/quality/samples/.
 * Never comments on merged PRs. Never merges. Never mutates GitHub.
 *
 * Risk weighting prefers `scripts/risk-tier.mjs` when present (throughput
 * plan item 3). Until that lands, a built-in path heuristic is used.
 *
 * Usage:
 *   node scripts/sample-merged.mjs                  # fetch via `gh`, write stub
 *   node scripts/sample-merged.mjs --dry-run        # print selection, no write
 *   node scripts/sample-merged.mjs --json           # machine-readable selection
 *
 * Test seam: pass `{ listMerged, riskForPaths, now, writeFile, mkdir }` via
 * `runSampleMerged(options)`.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const SAMPLE_DIR = path.join(REPO_ROOT, "knowledge/quality/samples");
const DEFAULT_SAMPLE_SIZE = 5;

/** @typedef {"high" | "medium" | "low"} RiskTier */

const TIER_WEIGHT = { high: 5, medium: 2, low: 1 };

const HIGH_PATH_HINTS = [
  /\/withdraw\//,
  /\/rewards\//,
  /referral/i,
  /\/ledger\//,
  /\/wallet\//,
  /\/payout\//,
  /\/auth\//,
  /\/identity\//,
  /\/session\//,
  /brand\.service/,
  /auto-?pick/i,
  /^\.depot\//,
  /check-commit-provenance/,
  /release-readiness/,
  /promote/,
];

const MEDIUM_PATH_HINTS = [/^apps\/api\//, /^packages\/contracts\//];

/**
 * Fallback risk when item 3's risk-tier script is not on the branch yet.
 * @param {string[]} files
 * @returns {{ tier: RiskTier, reasons: string[] }}
 */
export function heuristicRiskForPaths(files) {
  const reasons = [];
  for (const file of files) {
    const posix = file.replace(/\\/g, "/");
    for (const re of HIGH_PATH_HINTS) {
      if (re.test(posix)) {
        reasons.push(`high:${posix}`);
        return { tier: "high", reasons };
      }
    }
  }
  for (const file of files) {
    const posix = file.replace(/\\/g, "/");
    for (const re of MEDIUM_PATH_HINTS) {
      if (re.test(posix)) {
        reasons.push(`medium:${posix}`);
        return { tier: "medium", reasons };
      }
    }
  }
  return { tier: "low", reasons: ["low:default"] };
}

/**
 * Try to load item 3's risk-tier helper; fall back to the heuristic.
 */
export async function loadRiskForPaths() {
  const candidate = path.join(REPO_ROOT, "scripts/risk-tier.mjs");
  if (!fs.existsSync(candidate)) return heuristicRiskForPaths;
  try {
    const mod = await import(candidate);
    if (typeof mod.riskForPaths === "function") {
      return (files) => {
        const result = mod.riskForPaths(files);
        const tier = result?.tier ?? result?.risk ?? "medium";
        return {
          tier: /** @type {RiskTier} */ (
            tier === "high" || tier === "low" || tier === "medium" ? tier : "medium"
          ),
          reasons: result?.reasons ?? [],
        };
      };
    }
  } catch {
    // Fall through to heuristic — sampler must stay usable before D3 merges.
  }
  return heuristicRiskForPaths;
}

/**
 * Deterministic weighted sample without replacement.
 * Weight = TIER_WEIGHT[tier]. Uses a mulberry32 PRNG seeded from `seed`.
 */
export function pickWeightedSample(items, sampleSize, seed) {
  if (items.length <= sampleSize) return [...items];
  let state = seed >>> 0;
  const rand = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const pool = items.map((item) => ({
    item,
    weight: TIER_WEIGHT[item.tier] ?? 1,
  }));
  const picked = [];
  while (picked.length < sampleSize && pool.length > 0) {
    const total = pool.reduce((sum, row) => sum + row.weight, 0);
    let r = rand() * total;
    let idx = pool.length - 1;
    for (let i = 0; i < pool.length; i += 1) {
      r -= pool[i].weight;
      if (r <= 0) {
        idx = i;
        break;
      }
    }
    picked.push(pool[idx].item);
    pool.splice(idx, 1);
  }
  return picked;
}

export function dayStamp(date) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function renderSampleMarkdown({ day, selected, windowStart, windowEnd }) {
  const lines = [
    "---",
    "type: Runbook",
    `title: Merged-PR sample ${day}`,
    "description: Fresh-context review stubs for a daily sample of merged PRs (read-only).",
    "tags: [audience:internal, quality, sample-review]",
    `timestamp: ${windowEnd.toISOString()}`,
    "---",
    "",
    `# Merged-PR sample — ${day}`,
    "",
    `Window: ${windowStart.toISOString()} → ${windowEnd.toISOString()} (UTC).`,
    "",
    "Read-only. Do not comment on the merged PRs. Encode a finding that",
    "repeats twice as a type or lint rule (see knowledge/quality/README.md).",
    "",
    "## Selected",
    "",
  ];
  for (const pr of selected) {
    lines.push(
      `### #${pr.number} — ${pr.title}`,
      "",
      `- Tier: **${pr.tier}** (${(pr.reasons ?? []).slice(0, 3).join("; ") || "n/a"})`,
      `- Merged: ${pr.mergedAt}`,
      `- URL: ${pr.url}`,
      `- Files (sample): ${(pr.files ?? []).slice(0, 8).join(", ") || "(none listed)"}`,
      "",
      "Findings:",
      "",
      "- _TODO: fresh-context review_",
      "",
    );
  }
  return `${lines.join("\n")}\n`;
}

function defaultListMerged({ sinceIso, repo }) {
  const args = [
    "pr",
    "list",
    "--repo",
    repo,
    "--state",
    "merged",
    "--search",
    `merged:>=${sinceIso}`,
    "--limit",
    "100",
    "--json",
    "number,title,url,mergedAt,files",
  ];
  const out = execFileSync("gh", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const rows = JSON.parse(out);
  return rows.map((row) => ({
    number: row.number,
    title: row.title,
    url: row.url,
    mergedAt: row.mergedAt,
    files: (row.files ?? []).map((f) => f.path ?? f).filter(Boolean),
  }));
}

/**
 * @param {object} [options]
 */
export async function runSampleMerged(options = {}) {
  const now = options.now ?? new Date();
  const windowEnd = now;
  const windowStart = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const sampleSize = options.sampleSize ?? DEFAULT_SAMPLE_SIZE;
  const repo = options.repo ?? "mygogocash/gogocash-monorepo";
  const dryRun = Boolean(options.dryRun);
  const listMerged =
    options.listMerged ??
    (() =>
      defaultListMerged({
        sinceIso: windowStart.toISOString().slice(0, 10),
        repo,
      }));
  const riskForPaths = options.riskForPaths ?? (await loadRiskForPaths());
  const writeFile = options.writeFile ?? fs.writeFileSync;
  const mkdir = options.mkdir ?? ((p) => fs.mkdirSync(p, { recursive: true }));

  const merged = listMerged({ sinceIso: windowStart.toISOString(), repo });
  const inWindow = merged.filter((pr) => {
    if (!pr.mergedAt) return false;
    const t = Date.parse(pr.mergedAt);
    return Number.isFinite(t) && t >= windowStart.getTime() && t <= windowEnd.getTime();
  });

  const scored = inWindow.map((pr) => {
    const risk = riskForPaths(pr.files ?? []);
    return {
      ...pr,
      tier: risk.tier,
      reasons: risk.reasons,
    };
  });

  // Seed from the UTC day so the same day re-runs stably.
  const day = dayStamp(windowEnd);
  const seed = Number.parseInt(day.replaceAll("-", ""), 10);
  const selected = pickWeightedSample(scored, sampleSize, seed);

  const markdown = renderSampleMarkdown({
    day,
    selected,
    windowStart,
    windowEnd,
  });
  const outPath = path.join(SAMPLE_DIR, `${day}.md`);

  if (!dryRun) {
    mkdir(SAMPLE_DIR);
    writeFile(outPath, markdown);
  }

  return {
    day,
    outPath,
    windowStart,
    windowEnd,
    candidateCount: scored.length,
    selected,
    markdown,
    dryRun,
  };
}

function parseArgs(argv) {
  return {
    dryRun: argv.includes("--dry-run"),
    json: argv.includes("--json"),
  };
}

async function main(argv = process.argv.slice(2)) {
  const { dryRun, json } = parseArgs(argv);
  const result = await runSampleMerged({ dryRun });
  if (json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          day: result.day,
          outPath: result.outPath,
          dryRun: result.dryRun,
          candidateCount: result.candidateCount,
          selected: result.selected.map((pr) => ({
            number: pr.number,
            title: pr.title,
            tier: pr.tier,
            url: pr.url,
          })),
        },
        null,
        2,
      )}\n`,
    );
  } else {
    console.log(
      `sample-merged: ${result.candidateCount} candidate(s) in window, ` +
        `selected ${result.selected.length}` +
        (result.dryRun ? " (dry-run, not written)" : ` → ${result.outPath}`),
    );
    for (const pr of result.selected) {
      console.log(`  #${pr.number} [${pr.tier}] ${pr.title}`);
    }
  }
  return 0;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(err);
      process.exit(1);
    },
  );
}
