import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { isMaintenanceWritesFrozen } from '../common/maintenance-gate';
import {
  createApiRouteInventory,
  type ApiRouteInventory,
} from './api-route-inventory';
import {
  GET_WRITER_MAX_DEPTH,
  scanGetWriters,
  scanRequestPathWriters,
} from './get-writer-scan';

/**
 * Every GET handler that can write, and what the write freeze does with it
 * (#6406, Part 2). The scan finds them; this table classifies each one. A new
 * GET writer that is in none of the classes fails the spec, so the list the
 * gate refuses cannot go stale silently.
 *
 * Classes (the founder's decisions of 15 Nov 2026, 1A, 2A and 3A):
 * - `refused`: the gate answers 503 while the switch is on. The gate list
 *   itself lands in the next branch of #6406; this table is what it must equal.
 * - `held elsewhere (#6428)`: a callback from outside (the partner postbacks,
 *   the impact postback, the AdMob server callback). The callback hold of
 *   #6428 holds these so that none is lost; the freeze must not answer 503.
 * - `diverted while frozen (#6406 3A)`: stays open, but while the switch is
 *   on its write is not made: the read-audit row goes to the structured log,
 *   and the rate limiter does not count reads. The diversion lands in its own
 *   branch of #6406; this table is what it must cover.
 * - `allowed, because <reason>`: nothing is done to it.
 */
type GetWriterClass =
  | 'refused'
  | 'held elsewhere (#6428)'
  | 'diverted while frozen (#6406 3A)'
  | `allowed, because ${string}`;

const REFUSED: GetWriterClass = 'refused';
const HELD: GetWriterClass = 'held elsewhere (#6428)';
const DIVERTED: GetWriterClass = 'diverted while frozen (#6406 3A)';

/** Admin GET reads whose only write is `appendRead` (the scan checks that). */
const READ_AUDIT_ROUTES = [
  'AdminActivityController.exportCsv',
  'AdminController.exportConversionList',
  'AdminController.getDeepLinkList',
  'AdminController.listMyCashbackUsersGet',
  'AdminController.listMyCashbackUsersSummary',
  'AdminController.viewMyCahsback',
  'AdminController.withdrawAll',
  'AdminEmailsController.members',
  'AdminGoGoPassController.member',
  'AdminGoGoPassController.members',
  'AdminMoneyOperationsController.listStranded',
  'AdminProductAccessController.grants',
  'AdminSupportInboxController.get',
  'AdminSupportInboxController.list',
  'AdminSupportInboxController.summary',
  'AdminSupportInboxNotesController.listNotes',
  'CreditScoresController.findAll',
  'CreditScoresController.getAudit',
  'CreditScoresController.getScoreHistory',
  'CreditScoresController.getUserDetail',
  'CreditScoresController.summary',
  'DashboardController.getNumbers',
  'MemberActivityController.billing',
  'MemberActivityController.list',
  'MemberActivityController.messages',
  'MemberActivityController.signIns',
  'MemberLookupController.lookup',
  'MemberMergeController.preview',
  'MemberSummaryController.getOne',
  'MissingOrdersController.findAll',
  'MissingOrdersController.findOne',
  'ReferralsController.findAll',
  'ReferralsController.getFriendJourney',
  'ReferralsController.getInviteCodeJourneys',
  'TrackingLinksController.list',
  'TransactionsController.exportCsv',
  'TransactionsController.findAll',
  'TransactionsController.findOne',
  'UniversalSearchController.search',
  'UserController.balanceMyCashbackAdmin',
  'UserController.findAll',
  'WalletsController.findAll',
  'WithdrawalDetailController.getOne',
] as const;

const CLASSIFICATION: Readonly<Record<string, GetWriterClass>> = {
  // Refused: the tasks controller (superadmin, cron secret in the path).
  'TasksController.updateOffers': REFUSED,
  'TasksController.updatePoints': REFUSED,
  'TasksController.updateConversions': REFUSED,
  'TasksController.addConversionReward': REFUSED,
  'TasksController.changeConversionPaid': REFUSED,
  'TasksController.updateStatusConversionIsPending': REFUSED,
  'TasksController.getSpacialPointNextRound': REFUSED,
  'TasksController.reconcileConversions': REFUSED,
  // Refused: the rest.
  'PointController.savePoint': REFUSED,
  'InvolveController.findAll': REFUSED,
  'AuthController.siweNonce': REFUSED,
  'UserRatingController.getRating': REFUSED,
  'CommerceController.getCart': REFUSED,
  'CustomerBillingController.getGoGoPassStatus': REFUSED,
  'SponsorGoController.redirect': REFUSED,
  // Held by the callback hold of #6428. Impact is the same kind of callback
  // as the three the founder named; it is listed here so a reviewer sees it.
  'AccesstradeController.handleGetPostback': HELD,
  'InvolveController.handlePostback': HELD,
  'OptimiseController.handleGetPostback': HELD,
  'ImpactController.handleGetPostback': HELD,
  // The AdMob server callback: a callback from outside, held like the others.
  'RewardedAdsController.ssvGet': HELD,
  // Allowed: a scan false positive, checked by hand.
  'ReferralAttributionRepairController.history':
    'allowed, because it only reads: `history` calls `listForFriend` on the object `store()` builds, and the scan sees every function of that object literal, including its writes',
  ...Object.fromEntries(READ_AUDIT_ROUTES.map((name) => [name, DIVERTED])),
};

/**
 * Handlers the scan cannot follow, found by reading them. `updateOffers`
 * hands a provider registry to `syncEnabledAffiliateProviders`, which calls
 * the providers through an interface; the offer sync writes offers.
 */
const MISSED_BY_SCAN = ['TasksController.updateOffers'];

/**
 * Guards that write on every request they guard, GET included. A guard is
 * not a route, so the routes it covers are counted, not listed.
 */
const GUARD_WRITERS: Readonly<Record<string, GetWriterClass>> = {
  // One expiring counter row (one hour) per client and route. Refusing it
  // would refuse every rate-limited read, so while frozen it skips reads.
  RateLimitGuard: DIVERTED,
  PartnerCredentialGuard:
    'allowed, because it only bumps last_used_at, best effort, and no GET route uses it',
  PlayIntegrityGuard:
    'allowed, because it consumes a challenge nonce on money routes only, and no GET route uses it',
};
/** The scan misses this one: the store is chosen at run time behind an interface. */
const GUARDS_MISSED_BY_SCAN = ['RateLimitGuard'];

const handlersOf = (cls: string) =>
  Object.entries(CLASSIFICATION)
    .filter(([, c]) => c === cls)
    .map(([key]) => key)
    .sort();
const refusedHandlers = () => handlersOf('refused');

const asGatePath = (inventoryPath: string) =>
  inventoryPath.replace(/\{(\w+)\}/g, ':$1');

describe('GET handlers that can write', () => {
  let inventory: ApiRouteInventory;
  const found = scanGetWriters();
  const foundByHandler = new Map(
    found.map((w) => [`${w.controller}.${w.handler}`, w]),
  );

  beforeAll(async () => {
    const previous = {
      TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
      TELEGRAM_INSECURE_LOGIN_PAGES: process.env.TELEGRAM_INSECURE_LOGIN_PAGES,
    };
    process.env.TELEGRAM_BOT_TOKEN = 'dummy-test-only';
    process.env.TELEGRAM_INSECURE_LOGIN_PAGES = 'true';
    try {
      inventory = await createApiRouteInventory('a'.repeat(40));
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }, 120_000);

  it('finds a plausible number, so an empty scan cannot pass', () => {
    expect(found.length).toBeGreaterThan(40);
  });

  it('classifies every GET handler the scan flags: a new one fails here', () => {
    const unclassified = found
      .map((w) => `${w.controller}.${w.handler}`)
      .filter((key) => !(key in CLASSIFICATION));
    // To fix: classify it in the table: `refused` (and add it to the gate
    // list), `held elsewhere (#6428)`, `diverted while frozen`, or
    // `allowed, because ...` with a reason.
    expect(unclassified).toEqual([]);
  });

  it('has no table row for a handler that is gone or no longer flagged', () => {
    const stale = Object.keys(CLASSIFICATION).filter(
      (key) => !foundByHandler.has(key) && !MISSED_BY_SCAN.includes(key),
    );
    expect(stale).toEqual([]);
  });

  it('keeps the hand-found handlers on the list: the scan still cannot see them', () => {
    for (const key of MISSED_BY_SCAN) {
      expect(foundByHandler.has(key)).toBe(false);
      expect(CLASSIFICATION[key]).toBe('refused');
    }
  });

  it('allows a read-audit route only while that audit row is its only write', () => {
    const wrong = READ_AUDIT_ROUTES.filter(
      (key) => foundByHandler.get(key)?.writes.join(',') !== '.appendRead(',
    );
    expect(wrong).toEqual([]);
  });

  it('maps every classified handler to a GET route of the booted app', () => {
    const reads = inventory.routes.filter((r) => r.method === 'GET');
    const missing = Object.keys(CLASSIFICATION).filter(
      (key) => !reads.some((r) => `${r.controller}.${r.handler}` === key),
    );
    expect(missing).toEqual([]);
  });

  // Added by the gate branch of #6406: the gate's exported list of refused GET
  // routes equals the `refused` class, entry by entry and path by path. The
  // gate is not changed in this branch, so it cannot be asserted here.

  it('pins the refused class to the founder decision 1A: 15 routes', () => {
    expect(refusedHandlers()).toEqual([
      'AuthController.siweNonce',
      'CommerceController.getCart',
      'CustomerBillingController.getGoGoPassStatus',
      'InvolveController.findAll',
      'PointController.savePoint',
      'SponsorGoController.redirect',
      'TasksController.addConversionReward',
      'TasksController.changeConversionPaid',
      'TasksController.getSpacialPointNextRound',
      'TasksController.reconcileConversions',
      'TasksController.updateConversions',
      'TasksController.updateOffers',
      'TasksController.updatePoints',
      'TasksController.updateStatusConversionIsPending',
      'UserRatingController.getRating',
    ]);
  });

  it('pins the held class to decision 2A: the callbacks from outside', () => {
    expect(handlersOf('held elsewhere (#6428)')).toEqual([
      'AccesstradeController.handleGetPostback',
      'ImpactController.handleGetPostback',
      'InvolveController.handlePostback',
      'OptimiseController.handleGetPostback',
      'RewardedAdsController.ssvGet',
    ]);
  });

  it('counts the classes, so a move between them shows in review', () => {
    const count = (cls: string) =>
      Object.values(CLASSIFICATION).filter((c) => c === cls).length;
    expect(count('refused')).toBe(15);
    expect(count('held elsewhere (#6428)')).toBe(5);
    expect(count('diverted while frozen (#6406 3A)')).toBe(
      READ_AUDIT_ROUTES.length,
    );
    expect(READ_AUDIT_ROUTES.length).toBe(43);
    expect(
      Object.values(CLASSIFICATION).filter((c) => c.startsWith('allowed'))
        .length,
    ).toBe(1);
  });

  it('leaves the main read routes of the app unclassified: they do not write', () => {
    const reads = inventory.routes.filter((r) => r.method === 'GET');
    expect(reads.length).toBeGreaterThan(300);
    for (const path of [
      '/offer',
      '/user/profile',
      '/brand',
      '/point/quest-list/:startDate/:endDate',
    ]) {
      const route = reads.find((r) => asGatePath(r.path) === path);
      expect(route).toBeDefined();
      expect(`${route!.controller}.${route!.handler}` in CLASSIFICATION).toBe(
        false,
      );
    }
  });

  describe('the guards that write on every request', () => {
    it('classifies every guard, interceptor or middleware the scan flags', () => {
      const names = new Set([
        ...scanRequestPathWriters().map((w) => w.controller),
        ...GUARDS_MISSED_BY_SCAN,
      ]);
      expect([...names].sort()).toEqual(Object.keys(GUARD_WRITERS).sort());
    });

    it('has no GET route behind a writing guard that is allowed only because it has none', () => {
      for (const guard of ['PartnerCredentialGuard', 'PlayIntegrityGuard']) {
        expect(
          inventory.routes.filter(
            (r) => r.method === 'GET' && r.guards.includes(guard),
          ),
        ).toEqual([]);
      }
    });

    it('counts the GET routes the rate limit counter touches', () => {
      const counted = inventory.routes.filter(
        (r) => r.method === 'GET' && r.guards.includes('RateLimitGuard'),
      );
      expect(counted.length).toBeGreaterThan(50);
    });
  });

  it('leaves the switch off in this spec', () => {
    expect(
      isMaintenanceWritesFrozen(process.env.MAINTENANCE_WRITES_FROZEN_ENABLED),
    ).toBe(false);
  });
});

describe('the scan itself, on a small tree', () => {
  let dir: string;
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'get-writers-'));
    write(
      'a.controller.ts',
      `
@Controller('a')
export class AController {
  constructor(private readonly svc: AService) {}
  @Get('writes') writes() { return this.svc.save1(); }
  @Get('reads') reads() { return this.svc.find1(); }
  @Head('head') head() { return this.svc.save1(); }
  @Post('post') post() { return this.svc.save1(); }
  @Get('transaction') tx() { return this.svc.inTx(); }
  @Get('untyped') untyped(other) { return other.save1(); }
  @Get('deep') deep() { return this.svc.hop0(); }
  @Get('beyond') beyond() { return this.svc.far0(); }
  @Get('audit') audit() { return this.svc.log(); }
}
export class NotAController {
  @Get('nope') nope() { return this.save(); }
  save() { return this.model.create({}); }
}
`,
    );
    const hops = (prefix: string, n: number) =>
      Array.from({ length: n }, (_, i) =>
        i === n - 1
          ? `${prefix}${i}() { return this.model.updateOne({}, {}); }`
          : `${prefix}${i}() { return this.${prefix}${i + 1}(); }`,
      ).join('\n  ');
    write(
      'a.service.ts',
      `
export class AService {
  save1() { return this.model.create({}); }
  find1() { return this.model.find({}); }
  inTx() { return this.withTransaction(async () => 1); }
  log() { return this.activity.appendRead({}); }
  ${hops('hop', 3)}
  ${hops('far', GET_WRITER_MAX_DEPTH + 3)}
}
`,
    );
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const byHandler = () =>
    new Map(scanGetWriters(dir).map((w) => [w.handler, w]));

  it('flags a GET or HEAD that reaches a model write through its service', () => {
    const found = byHandler();
    expect(found.get('writes')?.chain).toEqual(['writes', 'save1']);
    expect(found.get('writes')?.writes).toEqual(['.create(']);
    expect(found.has('head')).toBe(true);
  });

  it('flags a transaction opener and an audit appender', () => {
    const found = byHandler();
    expect(found.get('tx')?.writes).toEqual(['withTransaction(']);
    expect(found.get('audit')?.writes).toEqual(['.appendRead(']);
  });

  it('does not flag a read, a POST, or a method of a class that is not a controller', () => {
    const found = byHandler();
    for (const name of ['reads', 'post', 'nope']) {
      expect(found.has(name)).toBe(false);
    }
  });

  it('follows calls to the depth limit and no further, and not through an untyped receiver', () => {
    const found = byHandler();
    expect(found.has('deep')).toBe(true);
    // The documented blind spots: too deep, and no written type to follow.
    expect(found.has('beyond')).toBe(false);
    expect(found.has('untyped')).toBe(false);
  });
});
