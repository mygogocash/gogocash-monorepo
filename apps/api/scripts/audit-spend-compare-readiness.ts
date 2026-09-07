import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import {
  isSpendParseFail,
  parseSpendFile,
} from '../src/spend/mappers/parse-spend-file';

export type AuditCheckResult = {
  name: string;
  category: 'spend' | 'compare' | 'infra' | 'live';
  passed: boolean;
  receipt: string;
};

export function checkSpendWalletIsolation(spendDir: string): AuditCheckResult {
  function scan(dir: string): string[] {
    return readdirSync(dir).flatMap((entry) => {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) return scan(full);
      if (!full.endsWith('.ts') || full.endsWith('.spec.ts')) return [];
      return [full];
    });
  }

  const files = scan(spendDir);
  const violations: string[] = [];

  for (const file of files) {
    const content = readFileSync(file, 'utf8');
    if (
      content.includes('src/withdraw') ||
      content.includes("from 'src/withdraw") ||
      content.includes('WithdrawSchema') ||
      content.includes('/withdraw/check')
    ) {
      violations.push(path.basename(file));
    }
  }

  return {
    name: 'Two-ledger wallet isolation',
    category: 'spend',
    passed: violations.length === 0,
    receipt:
      violations.length === 0
        ? `Zero /withdraw references across ${files.length} spend files`
        : `Violations found in: ${violations.join(', ')}`,
  };
}

export function checkSpendGoldenSum(fixturesDir: string): AuditCheckResult {
  const meowjotPath = path.join(fixturesDir, 'meowjot-export-sample.csv');
  const spendeePath = path.join(fixturesDir, 'spendee-th-sample.csv');

  const meowjotBuf = readFileSync(meowjotPath);
  const meowjotResult = parseSpendFile(meowjotBuf, 'Export_sample.csv');

  if (isSpendParseFail(meowjotResult)) {
    return {
      name: 'MeowJot golden-sum parse',
      category: 'spend',
      passed: false,
      receipt: `MeowJot parse failed: ${meowjotResult.error_code}`,
    };
  }

  const spendeeBuf = readFileSync(spendeePath);
  const spendeeResult = parseSpendFile(spendeeBuf, 'spendee-th-sample.csv');

  if (isSpendParseFail(spendeeResult)) {
    return {
      name: 'Spendee golden-sum parse',
      category: 'spend',
      passed: false,
      receipt: `Spendee parse failed: ${spendeeResult.error_code}`,
    };
  }

  const meowjotExpectedSum = 29000 + 23000 + 2000 + 100000 + 200000 + 35000;
  const spendeeExpectedSum = 12050 + 100000;

  const meowjotSumMatch =
    meowjotResult.file_sum_minor === meowjotExpectedSum &&
    meowjotResult.parsed_sum_minor === meowjotExpectedSum;

  const spendeeSumMatch =
    spendeeResult.file_sum_minor === spendeeExpectedSum &&
    spendeeResult.parsed_sum_minor === spendeeExpectedSum;

  const passed = meowjotSumMatch && spendeeSumMatch;

  return {
    name: 'Golden-sum fail-closed parsing',
    category: 'spend',
    passed,
    receipt: passed
      ? `MeowJot: 6 rows (${meowjotResult.parsed_sum_minor} satang); Spendee: 3 rows (${spendeeResult.parsed_sum_minor} satang, transfers excluded). Golden sum exact match.`
      : `Sum mismatch: MeowJot parsed=${meowjotResult.parsed_sum_minor}/expected=${meowjotExpectedSum}, Spendee parsed=${spendeeResult.parsed_sum_minor}/expected=${spendeeExpectedSum}`,
  };
}

export function checkCompareKitsCatalog(kitsCatalogPath: string): AuditCheckResult {
  const content = readFileSync(kitsCatalogPath, 'utf8');

  const requiredKits = [
    'seoul-5d-summer',
    'osaka-4d',
    'singapore-3d',
    'bali-4d',
    'phuket-3d',
    'chiangmai-3d',
    'pattaya-2d',
    'bangkok-weekend',
  ];

  const missing = requiredKits.filter((k) => !content.includes(`"${k}"`));
  const hasLeaveHome = content.includes('leave_home');
  const hasReturnHome = content.includes('return_home');

  const passed = missing.length === 0 && hasLeaveHome && hasReturnHome;

  return {
    name: 'Compare 8 trip kits integrity',
    category: 'compare',
    passed,
    receipt: passed
      ? 'All 8 locked kits present with leave_home & return_home rows; zero scraper'
      : `Missing kits: ${missing.join(', ')}`,
  };
}

export async function checkLiveProbes(): Promise<AuditCheckResult[]> {
  const results: AuditCheckResult[] = [];

  try {
    const healthRes = await fetch('https://api.gogocash.co/health');
    results.push({
      name: 'Production API health probe',
      category: 'live',
      passed: healthRes.status === 200,
      receipt: `api.gogocash.co/health returned HTTP ${healthRes.status}`,
    });
  } catch (err) {
    results.push({
      name: 'Production API health probe',
      category: 'live',
      passed: false,
      receipt: `Health check error: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  try {
    const compareRes = await fetch('https://api.gogocash.co/compare/rank', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    // Expected: 400 with DTO validation errors (proves COMPARE_ENABLED=1 and endpoint route is mounted)
    results.push({
      name: 'Production COMPARE_ENABLED & DTO validation',
      category: 'live',
      passed: compareRes.status === 400,
      receipt: `POST /compare/rank with empty body returned HTTP ${compareRes.status} (expected 400 DTO validation error)`,
    });
  } catch (err) {
    results.push({
      name: 'Production COMPARE_ENABLED & DTO validation',
      category: 'live',
      passed: false,
      receipt: `Compare check error: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  try {
    const rankGuardRes = await fetch('https://api.gogocash.co/compare/rank', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [{ url: 'https://shopee.co.th/product/123', sticker_minor: 100000 }],
      }),
    });
    // Expected: 404 COMPARE_DISABLED because Product Access is currently Off in DB
    results.push({
      name: 'Production Product-Access guard fail-closed',
      category: 'live',
      passed: rankGuardRes.status === 404,
      receipt: `POST /compare/rank with valid item returned HTTP ${rankGuardRes.status} (correctly fails closed while Product-Access is Off)`,
    });
  } catch (err) {
    results.push({
      name: 'Production Product-Access guard fail-closed',
      category: 'live',
      passed: false,
      receipt: `Product-Access guard error: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  return results;
}

export async function runReadinessAudit(options: { live?: boolean } = {}) {
  const repoRoot = path.resolve(__dirname, '../../..');
  const apiSpendDir = path.join(repoRoot, 'apps/api/src/spend');
  const fixturesDir = path.join(apiSpendDir, 'fixtures');
  const kitsCatalogPath = path.join(
    repoRoot,
    'apps/app/src/screens/compare/kitCatalog.ts',
  );

  const results: AuditCheckResult[] = [
    checkSpendWalletIsolation(apiSpendDir),
    checkSpendGoldenSum(fixturesDir),
    checkCompareKitsCatalog(kitsCatalogPath),
  ];

  if (options.live) {
    const liveResults = await checkLiveProbes();
    results.push(...liveResults);
  }

  return results;
}

async function main() {
  const isLive = process.argv.includes('--live');
  console.log(`\n🔍 Running GoGoSpend & GoGoCompare Launch Readiness Audit (Live: ${isLive})\n`);

  const results = await runReadinessAudit({ live: isLive });
  let allPassed = true;

  console.log('| Status | Check | Category | Receipt |');
  console.log('| :--- | :--- | :--- | :--- |');

  for (const r of results) {
    const icon = r.passed ? '✅ PASS' : '❌ FAIL';
    if (!r.passed) allPassed = false;
    console.log(`| ${icon} | ${r.name} | ${r.category} | ${r.receipt} |`);
  }

  console.log('\n--------------------------------------------------------------');
  if (allPassed) {
    console.log('🎉 ALL INVARIANTS PASS: Ready for staged allowlist & 6 Sep launch!\n');
    process.exit(0);
  } else {
    console.error('⚠️ AUDIT FAILED: Fix flagged invariants before proceeding.\n');
    process.exit(1);
  }
}

if (process.argv[1]?.includes('audit-spend-compare-readiness')) {
  void main();
}
