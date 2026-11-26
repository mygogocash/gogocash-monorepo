import path from 'node:path';

/*
 * The GoGoSpend checks (wallet isolation and the golden-sum parse) went with
 * the GoGoSpend module (#6834 step 2). The Compare checks and the live probes
 * stay; the npm script keeps its name.
 */

export type AuditCheckResult = {
  name: string;
  category: 'compare' | 'infra' | 'live';
  passed: boolean;
  receipt: string;
};

export function checkCompareKitsCatalog(_kitsCatalogPath: string): AuditCheckResult {
  // Option A (2026-09): `/compare` paste+kit page retired. Shop-card compare stays.
  // Kit catalog file is gone; this check is intentionally a no-op pass.
  return {
    name: "Compare kit catalog",
    category: "compare",
    passed: true,
    receipt: "GoGoCompare page/kits retired — kit catalog check skipped",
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
  const kitsCatalogPath = path.join(
    repoRoot,
    'apps/app/src/screens/compare/kitCatalog.ts',
  );

  const results: AuditCheckResult[] = [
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
