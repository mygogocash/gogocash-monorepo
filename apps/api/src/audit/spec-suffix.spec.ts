import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * A test-only file under a production folder must end in `.spec.ts`, so Jest
 * runs it and a production scan can skip it.
 *
 * Production folders are `apps/api/src/**` outside `test-support/`,
 * `fixtures/` and `__mocks__/`. A file is test-only when it imports
 * `@jest/globals`, `jest`, `mongodb-memory-server` or anything under
 * `test-support/`, when it calls `describe(`, `it(` or `test(` at the top
 * level (including `.each`), or when its name contains `.recorded.`,
 * `.contract.` or `.test.` and does not end in `.spec.ts`.
 *
 * Offenders already on main (22 Nov 2026) are frozen below. The list may
 * only shrink. Do not add a name. Delete a name only when that file is no
 * longer test-only, or when it ends in `.spec.ts`.
 */

const API_SRC = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(API_SRC, '../../..');
const SKIP_DIRS = new Set([
  'test-support',
  'fixtures',
  '__mocks__',
  'node_modules',
  'dist',
  'coverage',
]);
const CODE_EXT = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs']);

function stripComments(source: string): string {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];
    if (c === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && next === '*') {
      i += 2;
      while (
        i < source.length &&
        !(source[i] === '*' && source[i + 1] === '/')
      ) {
        out += source[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      i += 2;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

function stripCommentsAndStrings(source: string): string {
  const text = stripComments(source);
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "'" || c === '"' || c === '`') {
      const quote = c;
      i += 1;
      while (i < text.length) {
        if (text[i] === '\\') {
          i += 2;
          continue;
        }
        if (quote === '`' && text[i] === '$' && text[i + 1] === '{') break;
        if (text[i] === '\n') out += '\n';
        if (text[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

function specifierIsTest(spec: string): boolean {
  if (spec === '@jest/globals' || spec === 'jest' || spec.startsWith('jest/')) {
    return true;
  }
  if (
    spec === 'mongodb-memory-server' ||
    spec.startsWith('mongodb-memory-server/')
  ) {
    return true;
  }
  return spec.split(/[/\\]/).includes('test-support');
}

function importsTestOnly(source: string): boolean {
  const text = stripComments(source);
  const re =
    /\b(?:from|import|require)\s*\(\s*['"]([^'"]+)['"]|\bfrom\s+['"]([^'"]+)['"]|\bimport\s+['"]([^'"]+)['"]/g;
  for (const match of text.matchAll(re)) {
    const spec = match[1] || match[2] || match[3];
    if (spec && specifierIsTest(spec)) return true;
  }
  return false;
}

function callsTestAtTopLevel(source: string): string | null {
  const text = stripCommentsAndStrings(source);
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '{' || c === '(' || c === '[') {
      depth += 1;
      continue;
    }
    if (c === '}' || c === ')' || c === ']') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth !== 0) continue;
    const word = /^[A-Za-z_$][\w$]*/.exec(text.slice(i));
    if (!word || !/^(describe|it|test)$/.test(word[0])) continue;
    const prev = i === 0 ? '' : text[i - 1];
    if (/[\w$.]/.test(prev)) continue;
    const prefix = text.slice(Math.max(0, i - 40), i);
    if (/(?:function|class)\s+$/.test(prefix)) continue;
    let j = i + word[0].length;
    const member = /^\.\s*[A-Za-z_$][\w$]*/.exec(text.slice(j));
    if (member) j += member[0].length;
    if (/^\s*\(/.test(text.slice(j))) return word[0];
  }
  return null;
}

function offenderReason(rel: string, text: string): string | false {
  if (rel.endsWith('.spec.ts')) return false;
  const base = path.basename(rel);
  if (/\.(recorded|contract|test)\./.test(base)) return 'name';
  const ext = path.extname(rel);
  if (rel.endsWith('.d.ts') || !CODE_EXT.has(ext)) return false;
  if (importsTestOnly(text)) return 'import';
  const call = callsTestAtTopLevel(text);
  if (call) return `call:${call}`;
  return false;
}

function offendersOnDisk(): string[] {
  const found: string[] = [];
  const visit = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (SKIP_DIRS.has(name)) continue;
      const abs = path.join(dir, name);
      if (statSync(abs).isDirectory()) {
        visit(abs);
        continue;
      }
      const rel = path.relative(REPO_ROOT, abs).split(path.sep).join('/');
      if (rel.endsWith('.spec.ts') || rel.endsWith('.d.ts')) continue;
      const ext = path.extname(name);
      const named = /\.(recorded|contract|test)\./.test(name);
      if (!named && !CODE_EXT.has(ext)) continue;
      const why = offenderReason(rel, readFileSync(abs, 'utf8'));
      if (why) found.push(rel);
    }
  };
  visit(API_SRC);
  found.sort();
  return found;
}

const FROZEN_SPEC_SUFFIX_OFFENDERS: readonly string[] = [
  'apps/api/src/accesstrade/accesstrade.port.contract.ts',
  'apps/api/src/admin/activity/testing/activity-recording-kit.ts',
  'apps/api/src/admin/admin-banners.port.contract.ts',
  'apps/api/src/admin/admin-curated-lists.port.contract.ts',
  'apps/api/src/admin/admin-offer-review.port.contract.ts',
  'apps/api/src/admin/admin-top-brands.port.contract.ts',
  'apps/api/src/admin/affiliate-catalog/affiliate-catalog.port.contract.ts',
  'apps/api/src/admin/brand-grouping/brand-grouping.port.contract.ts',
  'apps/api/src/admin/brand-grouping/testing/fake-brand-grouping-models.ts',
  'apps/api/src/admin/brand-grouping/testing/recorded-effects.ts',
  'apps/api/src/admin/brand-match/brand-match.port.contract.ts',
  'apps/api/src/admin/category-order/category-order.port.contract.ts',
  'apps/api/src/admin/category-order/testing/fake-category-store.ts',
  'apps/api/src/admin/closed-beta-invite.port.contract.ts',
  'apps/api/src/admin/commission-management/commission-management.port.contract.ts',
  'apps/api/src/admin/credit-scores/credit-scores.port.contract.ts',
  'apps/api/src/admin/dashboard/dashboard-engagement.port.contract.ts',
  'apps/api/src/admin/dashboard/dashboard-members.port.contract.ts',
  'apps/api/src/admin/dashboard/dashboard-money.port.contract.ts',
  'apps/api/src/admin/dashboard/testing/fake-dashboard-members-store.ts',
  'apps/api/src/admin/dashboard/testing/fake-dashboard-money-store.ts',
  'apps/api/src/admin/dashboard/testing/recorded-commands.ts',
  'apps/api/src/admin/discover/discover-section.port.contract.ts',
  'apps/api/src/admin/find-campaign/find-campaign.port.contract.ts',
  'apps/api/src/admin/gogopass/admin-gogopass.port.contract.ts',
  'apps/api/src/admin/gogopass/testing/recorded-reads.ts',
  'apps/api/src/admin/lookup/admin-lookup.port.contract.ts',
  'apps/api/src/admin/member-activity/member-activity.port.contract.ts',
  'apps/api/src/admin/member-activity/testing/fake-member-activity-store.ts',
  'apps/api/src/admin/member-activity/testing/recorded-effects.ts',
  'apps/api/src/admin/member-merge/testing/recorded-merge-rows.ts',
  'apps/api/src/admin/member-summary/member-summary.port.contract.ts',
  'apps/api/src/admin/member-summary/testing/fake-member-read-models.ts',
  'apps/api/src/admin/member-summary/testing/recorded-reads.ts',
  'apps/api/src/admin/membership/membership-summary.port.contract.ts',
  'apps/api/src/admin/membership/membership.port.contract.ts',
  'apps/api/src/admin/membership/testing/fake-membership-store.ts',
  'apps/api/src/admin/membership/testing/fake-membership-summary-store.ts',
  'apps/api/src/admin/membership/testing/recording-kit.ts',
  'apps/api/src/admin/missing-orders/missing-orders.port.contract.ts',
  'apps/api/src/admin/missing-orders/testing/fake-missing-orders-store.ts',
  'apps/api/src/admin/money-operations/testing/outside-services.ts',
  'apps/api/src/admin/money-operations/testing/partner-reread-stand-in.ts',
  'apps/api/src/admin/money-operations/testing/recording-effects.ts',
  'apps/api/src/admin/notifications/admin-notification.port.contract.ts',
  'apps/api/src/admin/notifications/testing/fake-admin-notification-store.ts',
  'apps/api/src/admin/notifications/testing/recorded-commands.ts',
  'apps/api/src/admin/search/search-rule.contract.ts',
  'apps/api/src/admin/search/search-rules.port.contract.ts',
  'apps/api/src/admin/search/search-terms.port.contract.ts',
  'apps/api/src/admin/search/testing/fake-search-rules-store.ts',
  'apps/api/src/admin/search/testing/fake-search-terms-store.ts',
  'apps/api/src/admin/search/testing/search-recording-kit.ts',
  'apps/api/src/admin/subscriptions/subscription-plans.port.contract.ts',
  'apps/api/src/admin/subscriptions/subscriptions.port.contract.ts',
  'apps/api/src/admin/subscriptions/testing/fake-subscriptions-store.ts',
  'apps/api/src/admin/testing/admin-identity-recording.ts',
  'apps/api/src/admin/testing/category-routes-app.ts',
  'apps/api/src/admin/testing/fake-admin-banner-models.ts',
  'apps/api/src/admin/testing/fake-admin-curated-models.ts',
  'apps/api/src/admin/testing/fake-admin-top-brands-models.ts',
  'apps/api/src/admin/testing/fake-catalogue-models.ts',
  'apps/api/src/admin/testing/fake-offer-review-models.ts',
  'apps/api/src/admin/testing/merchandising-routes-app.ts',
  'apps/api/src/admin/testing/offer-routes-app.ts',
  'apps/api/src/admin/tracking-test-orders/tracking-test-orders.port.contract.ts',
  'apps/api/src/admin/universal-search/testing/fake-universal-search-store.ts',
  'apps/api/src/admin/universal-search/universal-search.port.contract.ts',
  'apps/api/src/admin/withdrawal-detail/withdrawal-detail.port.contract.ts',
  'apps/api/src/ads/rewarded-ad-permit.port.contract.ts',
  'apps/api/src/analytics/analytics-outbox.port.contract.ts',
  'apps/api/src/analytics/posthog-person-deletion.port.contract.ts',
  'apps/api/src/app-chrome/app-chrome.port.contract.ts',
  'apps/api/src/app-open-popup/app-open-popup.contract.ts',
  'apps/api/src/app-open-popup/app-open-popup.port.contract.ts',
  'apps/api/src/auth-provider-availability/auth-provider-availability.port.contract.ts',
  'apps/api/src/common/scheduler-lock/scheduler-lock.port.contract.ts',
  'apps/api/src/compare/compare.port.contract.ts',
  'apps/api/src/countries/countries.port.contract.ts',
  'apps/api/src/customer-billing/customer-billing.port.contract.ts',
  'apps/api/src/customer-billing/customer-entitlement.port.contract.ts',
  'apps/api/src/customer-billing/gogopass-billing-ledger.contract.ts',
  'apps/api/src/customer-billing/gogopass-index.contract.ts',
  'apps/api/src/customer-billing/testing/fake-customer-billing-store.ts',
  'apps/api/src/customer-billing/testing/fake-customer-entitlement-store.ts',
  'apps/api/src/customer-billing/testing/recording-kit.ts',
  'apps/api/src/daily-checkin/daily-checkin.port.contract.ts',
  'apps/api/src/daily-checkin/testing/daily-checkin-postgres-harness.ts',
  'apps/api/src/data-access/lease.port.contract.ts',
  'apps/api/src/data-access/transaction.contract.ts',
  'apps/api/src/email/resend-webhook/resend-webhook.port.contract.ts',
  'apps/api/src/floating-widget/floating-widget.port.contract.ts',
  'apps/api/src/fx/fx.port.contract.ts',
  'apps/api/src/golink/golink.port.contract.ts',
  'apps/api/src/home-layout/home-layout.port.contract.ts',
  'apps/api/src/impact/impact.port.contract.ts',
  'apps/api/src/involve/conversion-ingest.port.contract.ts',
  'apps/api/src/involve/involve-click-write.port.contract.ts',
  'apps/api/src/involve/involve-read.port.contract.ts',
  'apps/api/src/involve/involve-storage-index.port.contract.ts',
  'apps/api/src/involve/testing/conversion-ingest-recording.ts',
  'apps/api/src/legal-documents/legal-document.contract.ts',
  'apps/api/src/market-availability/market-availability.port.contract.ts',
  'apps/api/src/media/media.port.contract.ts',
  'apps/api/src/member-sign-in/member-sign-in.port.contract.ts',
  'apps/api/src/notification-campaign/campaign-inbox-cursor.port.contract.ts',
  'apps/api/src/notification-campaign/campaign-inbox-item.port.contract.ts',
  'apps/api/src/notification-campaign/campaign-outbox.port.contract.ts',
  'apps/api/src/notification-campaign/campaign-recipient.port.contract.ts',
  'apps/api/src/notification-campaign/notification-campaign.port.contract.ts',
  'apps/api/src/notification/email-outcome-counts.contract-cases.ts',
  'apps/api/src/notification/expo-receipt.port.contract.ts',
  'apps/api/src/notification/notification-delivery.port.contract.ts',
  'apps/api/src/notification/notification-preference.port.contract.ts',
  'apps/api/src/notification/notification-skip-count.port.contract.ts',
  'apps/api/src/notification/push-device.port.contract.ts',
  'apps/api/src/notification/push-outbox.port.contract.ts',
  'apps/api/src/offer/banner-destination.contract.ts',
  'apps/api/src/offer/brand-name-lookup.port.contract.ts',
  'apps/api/src/offer/coupon-insights.port.contract.ts',
  'apps/api/src/offer/home-feed.port.contract.ts',
  'apps/api/src/offer/landing-rail.contract.ts',
  'apps/api/src/offer/missing-order-claim.port.contract.ts',
  'apps/api/src/offer/mission-order.contract.ts',
  'apps/api/src/offer/offer-browse-read.port.contract.ts',
  'apps/api/src/offer/offer-cashback-allowed.port.contract.ts',
  'apps/api/src/offer/offer-catalogue-read.port.contract.ts',
  'apps/api/src/offer/offer-category-read.port.contract.ts',
  'apps/api/src/offer/offer-coupon-read.port.contract.ts',
  'apps/api/src/offer/offer-coupon-write.port.contract.ts',
  'apps/api/src/offer/offer-favorite.port.contract.ts',
  'apps/api/src/offer/offer-public-cms-read.port.contract.ts',
  'apps/api/src/offer/offer-storage.port.contract.ts',
  'apps/api/src/offer/specific-page-banner.contract.ts',
  'apps/api/src/offer/testing/every-log-effect.ts',
  'apps/api/src/offer/testing/exact-command-log.ts',
  'apps/api/src/offer/testing/fake-coupon-insights-store.ts',
  'apps/api/src/offer/testing/fake-coupon-store.ts',
  'apps/api/src/offer/testing/fake-favorite-store.ts',
  'apps/api/src/offer/testing/fake-missing-order-store.ts',
  'apps/api/src/offer/testing/fake-offer-store.ts',
  'apps/api/src/offer/testing/fake-public-cms-store.ts',
  'apps/api/src/offer/testing/transaction-command-log.ts',
  'apps/api/src/offer/top-brand-membership.port.contract.ts',
  'apps/api/src/offer/top-brand.contract.ts',
  'apps/api/src/ops-alert/alert-digests.port.contract.ts',
  'apps/api/src/ops-alert/alert-ledger.port.contract.ts',
  'apps/api/src/ops-alert/alert-sweeps.port.contract.ts',
  'apps/api/src/ops-alert/daily-report.port.contract.ts',
  'apps/api/src/ops-alert/ops-alert-delivery.port.contract.ts',
  'apps/api/src/ops-alert/partner-order-notice.port.contract.ts',
  'apps/api/src/ops-alert/referral-digests.port.contract.ts',
  'apps/api/src/ops-alert/scheduler-health.port.contract.ts',
  'apps/api/src/ops-alert/shop-orders-watch-runs.port.contract.ts',
  'apps/api/src/ops-alert/tap-reports.port.contract.ts',
  'apps/api/src/ops-alert/testing/referral-digests-fake-store.ts',
  'apps/api/src/ops-alert/untagged-order-alert-settings.port.contract.ts',
  'apps/api/src/optimise/optimise.port.contract.ts',
  'apps/api/src/partner/partner-program.contract.ts',
  'apps/api/src/pdpa/pdpa-consent.port.contract.ts',
  'apps/api/src/pdpa/pdpa-export.port.contract.ts',
  'apps/api/src/pdpa/pdpa-gather.port.contract.ts',
  'apps/api/src/pdpa/testing/fake-pdpa-models.ts',
  'apps/api/src/play-integrity/play-integrity-recorded-trace.ts',
  'apps/api/src/play-integrity/play-integrity.port.contract.ts',
  'apps/api/src/point/daily-points.port.contract.ts',
  'apps/api/src/point/point.port.contract.ts',
  'apps/api/src/point/quest-brand-popularity.port.contract.ts',
  'apps/api/src/point/quest-task-activity.port.contract.ts',
  'apps/api/src/point/quest-task-catalog.contract.ts',
  'apps/api/src/point/quest-task.contract.ts',
  'apps/api/src/point/testing/fake-aggregation-model.ts',
  'apps/api/src/policy/category-integrity.port.contract.ts',
  'apps/api/src/policy/policy-integrity-fence.port.contract.ts',
  'apps/api/src/policy/policy-media-asset-registry.port.contract.ts',
  'apps/api/src/policy/policy-media-cleanup.port.contract.ts',
  'apps/api/src/policy/policy-media-write.port.contract.ts',
  'apps/api/src/policy/testing/fake-category-integrity-store.ts',
  'apps/api/src/policy/testing/fake-policy-media-write-store.ts',
  'apps/api/src/problem-report/problem-report.port.contract.ts',
  'apps/api/src/product-access/product-access.port.contract.ts',
  'apps/api/src/programme-rules/programme-rules.port.contract.ts',
  'apps/api/src/quest-task-engine/quest-outbox.port.contract.ts',
  'apps/api/src/quest-task-engine/quest-task-index.contract.ts',
  'apps/api/src/saved/saved-items-member-data.port.contract.ts',
  'apps/api/src/saved/saved-items.port.contract.ts',
  'apps/api/src/share/share.port.contract.ts',
  'apps/api/src/shop-links/shop-links-member.port.contract.ts',
  'apps/api/src/sponsor/sponsor-admin.port.contract.ts',
  'apps/api/src/sponsor/sponsor-attribution.port.contract.ts',
  'apps/api/src/sponsor/sponsor-go.port.contract.ts',
  'apps/api/src/sponsor/sponsor-index.contract.ts',
  'apps/api/src/sponsor/sponsor-partner-events.port.contract.ts',
  'apps/api/src/sponsor/sponsor.contract.ts',
  'apps/api/src/support-inbox/support-chat.port.contract.ts',
  'apps/api/src/support-inbox/support-inbox-list.port.contract.ts',
  'apps/api/src/support-inbox/support-inbox-notes.port.contract.ts',
  'apps/api/src/support-inbox/support-inbox-thread.port.contract.ts',
  'apps/api/src/support-inbox/support-line-auto-ack.port.contract.ts',
  'apps/api/src/support-inbox/support-retention.port.contract.ts',
  'apps/api/src/support-inbox/support-wake-push.port.contract.ts',
  'apps/api/src/tasks/tasks.port.contract.ts',
  'apps/api/src/tracking-tap/tracking-tap-drop-count.port.contract.ts',
  'apps/api/src/tracking-tap/tracking-tap.port.contract.ts',
  'apps/api/src/user/gogopass-account-lifecycle.port.contract.ts',
  'apps/api/src/user/testing/fake-user-read.ts',
  'apps/api/src/user/user-identity.port.contract.ts',
  'apps/api/src/user/user-read-0c.contract-cases.ts',
  'apps/api/src/user/user-read.port.contract.ts',
];

describe('spec suffix', () => {
  it('matches the frozen offenders and no others', () => {
    const found = offendersOnDisk();
    expect(found).toEqual([...FROZEN_SPEC_SUFFIX_OFFENDERS]);
    expect(
      found.some(
        (file) =>
          file.includes('/test-support/') ||
          file.includes('/fixtures/') ||
          file.includes('/__mocks__/'),
      ),
    ).toBe(false);
  });

  it('pins the name, import and call rules', () => {
    expect(
      offenderReason(
        'apps/api/src/sample/foo.contract.ts',
        'export const value = 1;\n',
      ),
    ).toBe('name');
    expect(
      offenderReason(
        'apps/api/src/sample/foo.spec.ts',
        "import { describe } from '@jest/globals';\ndescribe('a', () => {});\n",
      ),
    ).toBe(false);
    expect(
      offenderReason(
        'apps/api/src/sample/foo.ts',
        "import { it } from '@jest/globals';\n",
      ),
    ).toBe('import');
    expect(
      offenderReason(
        'apps/api/src/sample/foo.ts',
        "describe('a', () => {});\n",
      ),
    ).toBe('call:describe');
    expect(
      offenderReason(
        'apps/api/src/sample/foo.ts',
        "describe.each([[1]])('a', () => {});\n",
      ),
    ).toBe('call:describe');
    expect(
      offenderReason(
        'apps/api/src/sample/foo.ts',
        "const ok = /a/.test('a');\n",
      ),
    ).toBe(false);
    expect(
      offenderReason(
        'apps/api/src/sample/foo.ts',
        'function describe(value: string) {\n  return value;\n}\n',
      ),
    ).toBe(false);
    expect(
      offenderReason(
        'apps/api/src/sample/foo.ts',
        "import { readRows } from 'src/test-support/recorded-rows';\n",
      ),
    ).toBe('import');
  });

  it('does not flag a production describe function or a regex test call', () => {
    for (const rel of [
      'apps/api/src/brand/brand-countries.ts',
      'apps/api/src/audit/script-inventory.ts',
      'apps/api/src/legal-documents/legal-document.service.ts',
    ]) {
      expect(
        offenderReason(rel, readFileSync(path.join(REPO_ROOT, rel), 'utf8')),
      ).toBe(false);
    }
  });
});
