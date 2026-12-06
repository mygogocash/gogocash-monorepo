import fs from 'node:fs';
import path from 'node:path';

const apiRoot = path.resolve(__dirname, '..');

const mongoSearchSources = [
  'src/admin/admin.service.ts',
  // #6402 Part 7: the member timeline's search (a shop name or a wallet
  // line's reason) moved from the service to its adapter.
  'src/admin/member-activity/member-activity.mongo.adapter.ts',
  'src/admin/transactions/transactions.service.ts',
  'src/golink/golink.mongo.adapter.ts',
  // #6463 Part 13: the coupon search moved from the service to its adapter.
  'src/offer/offer-coupon-read.mongo.adapter.ts',
  'src/user/user.service.ts',
  // #6405 Part 25b: the member's withdrawal history search (an address, an
  // account name, a bank name or an account number) moved from the withdraw
  // service to the read port's adapter.
  'src/withdraw/withdraw-read.mongo.adapter.ts',
] as const;

/** Services flagged by CodeQL that must route regex/search through mongo-query helpers. */
const mongoQueryHelperSources = [
  'src/admin/admin.service.ts',
  // #4361: the credit-score list's search (an email or a username); #6402
  // Part 23a moved it from the service to its adapter.
  'src/admin/credit-scores/credit-scores.mongo.adapter.ts',
  // #4209: the GoGoPass member search (username part or member id); #6402
  // Part 9b moved it from the service to its adapter.
  'src/admin/gogopass/admin-gogopass.mongo.adapter.ts',
  'src/admin/membership/membership.service.ts',
  // #4209 and #5633: the membership list's member search (an email or a
  // username); #6402 Part 21 moved it from the service to its adapter.
  'src/admin/membership/membership.mongo.adapter.ts',
  'src/admin/missing-orders/missing-orders.service.ts',
  'src/admin/referrals/referrals.service.ts',
  'src/admin/search/search.service.ts',
  'src/admin/subscriptions/subscriptions.service.ts',
  'src/admin/transactions/transactions.service.ts',
  'src/brand/brand.service.ts',
  'src/catalog/catalog.service.ts',
  'src/catalog/commerce.service.ts',
  // media.service no longer builds regex/search queries (#4255 multipart upload).
  'src/gototrack/gototrack.service.ts',
  'src/offer/offer.service.ts',
  'src/point/point.service.ts',
  'src/telegram-bot/telegram-auth.controller.ts',
  'src/withdraw/withdraw.service.ts',
] as const;

describe('mongo search regex safety', () => {
  it.each(mongoSearchSources)(
    'given %s > then user search terms use escapeRegexLiteral before $regex',
    (relativePath) => {
      const source = fs.readFileSync(path.join(apiRoot, relativePath), 'utf8');

      expect(source).toContain('escapeRegexLiteral');
      expect(source).not.toMatch(/\{\s*\$regex:\s*search,/);
    },
  );

  it.each(mongoQueryHelperSources)(
    'given %s > then imports mongo-query helpers',
    (relativePath) => {
      const source = fs.readFileSync(path.join(apiRoot, relativePath), 'utf8');

      expect(source).toMatch(/from ['"]src\/common\/mongo-query['"]/);
    },
  );
});
