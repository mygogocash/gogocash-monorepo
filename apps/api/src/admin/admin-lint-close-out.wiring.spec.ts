import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * #6402 Part 44: the close-out of the admin folder on the data-access layer's
 * lint list. Eight folders that never held a model are listed with no named
 * exception, and `admin/admin.service.ts` is listed as one file with one named
 * exception per reference the money half (#6405) and a few offer calls still
 * hold. The lint itself (`npm run lint:ci`) is what refuses a model injected
 * again; this spec pins what the list and the exception table must say, so
 * dropping an entry (which would leave the folder unguarded and still pass the
 * lint) fails a CI-run spec.
 */
const LINT = readFileSync(
  path.join(__dirname, '../../../../scripts/lint-model-injection.mjs'),
  'utf8',
);
const SERVICE = readFileSync(path.join(__dirname, 'admin.service.ts'), 'utf8');

const LIST = (
  /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
    LINT,
  )?.[1] ?? ''
).replace(/\/\/.*$/gm, '');
const ENTRIES = [...LIST.matchAll(/'([^']+)'/g)].map((match) => match[1]);

const FOLDERS_WITH_NO_MODEL = [
  'admin/dto',
  'admin/feature-status',
  'admin/involve-quota',
  'admin/qa-seed',
  'admin/shop-orders-watch',
  'admin/summary',
  'admin/tracking-liveness',
  'admin/untagged-orders',
];

/** Every named exception of `admin/admin.service.ts`, as `[call, ticket]`. */
const SERVICE_EXCEPTIONS = [
  ...LINT.matchAll(
    /file: 'admin\/admin\.service\.ts',\s*call: '([^']+)',\s*ticket: '(#\d+)'/g,
  ),
].map((match): [string, string] => [match[1], match[2]]);

/** What the money half and the offer calls still hold, and who moves it. */
const EXPECTED_EXCEPTIONS: Array<[string, string]> = [
  ['@InjectModel(Withdraw.name)', '#6405'],
  ['@InjectModel(WithdrawFeeCoupon.name)', '#6405'],
  ['@InjectModel(WithdrawFeeCouponRedemption.name)', '#6405'],
  ['@InjectModel(GoGoPassBenefitRedemption.name)', '#6405'],
  ['@InjectModel(User.name)', '#6405'],
  ['@InjectModel(FeeRate.name)', '#6405'],
  ['@InjectModel(Offer.name)', '#6405'],
  ['@InjectModel(Brand.name)', '#6402'],
  ['@InjectModel(Conversion.name)', '#6405'],
  ['@InjectModel(TopBrandConfig.name)', '#6402'],
  ['@InjectConnection()', '#6405'],
  ['@InjectModel(WithdrawMethod.name)', '#6405'],
  ['@InjectModel(BrandTermsVersion.name)', '#6405'],
  ['@InjectModel(InvolveShop.name)', '#6402'],
  ['created.save({session})', '#6405'],
  ['mongoSessionOf(tx)', '#6402'],
];

describe('the admin close-out on the data-access layer lint list (#6402 Part 44)', () => {
  it.each(FOLDERS_WITH_NO_MODEL)(
    'lists %s, with no named exception',
    (folder) => {
      expect(ENTRIES).toContain(folder);
      expect(LINT).not.toContain(`file: '${folder}/`);
    },
  );

  it('lists the root admin service as one file, never the whole admin folder', () => {
    expect(ENTRIES).toContain('admin/admin.service.ts');
    // `admin` beside `admin/admin.service.ts` is a lint finding, and listing
    // `admin` would also cover modules that have not moved.
    expect(ENTRIES).not.toContain('admin');
  });

  it('keeps one named exception per reference of the root admin service, each naming its ticket', () => {
    const sorted = (rows: Array<[string, string]>) =>
      [...rows].sort((a, b) => (a.join() < b.join() ? -1 : 1));
    expect(sorted(SERVICE_EXCEPTIONS)).toEqual(sorted(EXPECTED_EXCEPTIONS));
  });

  it('matches every injected model of the service with an exception, so none is left unnamed', () => {
    const injected = [
      ...SERVICE.matchAll(
        /@Inject(?:Model\([A-Za-z]+\.name\)|Connection\(\))/g,
      ),
    ].map((match) => match[0]);
    const excepted = SERVICE_EXCEPTIONS.map(([call]) => call).filter((call) =>
      call.startsWith('@Inject'),
    );
    expect(injected.sort()).toEqual(excepted.sort());
  });
});
