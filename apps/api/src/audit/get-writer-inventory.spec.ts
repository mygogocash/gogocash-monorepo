import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  MAINTENANCE_REFUSED_GET_ROUTES,
  isMaintenanceWritesFrozen,
} from '../common/maintenance-gate';
import {
  createApiRouteInventory,
  type ApiRouteInventory,
} from './api-route-inventory';
import {
  FX_HOOK_PATTERN,
  FX_SEAM_SINKS,
  FX_SNAPSHOT_KIND,
  GET_WRITER_MAX_DEPTH,
  scanFunctionsReaching,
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
 * - `saves the exchange-rate cache (#6406)`: stays open, and nothing is
 *   done to it. The handler reads a balance or an amount in another currency,
 *   and the exchange rate read can save an `fx_rate_snapshot` row, record the
 *   health of the rate sources and raise an ops alert, through hooks registered
 *   at start-up. The save is fire and forget and a failed save is swallowed
 *   (`fx_rate_snapshot_save_failed` is logged). On a warm process the read
 *   answers from memory; on a cold start it answers from the live fetch or from
 *   the stored snapshot (a database read), whether or not the database accepts
 *   writes. A snapshot row saved after the final copy is a cache row and is not
 *   needed on the new database; the source-health rows and the alert ledger row
 *   saved after the final copy are lost as well. Recorded on
 *   #6406 (15 Nov 2026); not verified by a run against a database that refuses
 *   writes.
 * - `allowed, because <reason>`: nothing is done to it.
 */
type GetWriterClass =
  | 'refused'
  | 'held elsewhere (#6428)'
  | 'diverted while frozen (#6406 3A)'
  | 'saves the exchange-rate cache (#6406)'
  | `allowed, because ${string}`;

const REFUSED: GetWriterClass = 'refused';
const HELD: GetWriterClass = 'held elsewhere (#6428)';
const DIVERTED: GetWriterClass = 'diverted while frozen (#6406 3A)';
const FX_STORE: GetWriterClass = 'saves the exchange-rate cache (#6406)';

/**
 * GET handlers whose only writes are the FX seam, and for admin routes the
 * read-audit row. Admin unless marked. `MemberMergeController.preview` has both
 * the audit row and the FX write (its wallet balances are priced), so it is
 * here and not with the read-audit routes.
 */
const FX_STORE_ROUTES = [
  // Member-facing: the signed-in member's closure payout, in THB. It reads the
  // withdraw gate's balance (`checkWithdraw`) with the default FX policy.
  'AccountClosurePayoutController.answer',
  'AdminController.withdrawSummary',
  'MemberMergeController.preview',
  'PointController.getQuestRankList',
  'WalletsController.findOne',
] as const;

/** Admin GET reads whose only write is `appendRead` (the scan checks that). */
const READ_AUDIT_ROUTES = [
  'AdminAccessRequestsController.list',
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
  ...Object.fromEntries(FX_STORE_ROUTES.map((name) => [name, FX_STORE])),
};

/**
 * Handlers the scan cannot follow, found by reading them. `updateOffers`
 * hands a provider registry to `syncEnabledAffiliateProviders`, which calls
 * the providers through an interface; the offer sync writes offers.
 * `addConversionReward` writes conversion rewards and the quest completion
 * stamp through `WithdrawStorePort` (`this.storePort().*`).
 */
const MISSED_BY_SCAN = [
  'TasksController.updateOffers',
  'TasksController.addConversionReward',
];

/**
 * Guards that write on every request they guard, GET included. A guard is
 * not a route, so the routes it covers are counted, not listed.
 */
const GUARD_WRITERS: Readonly<Record<string, GetWriterClass>> = {
  // One expiring counter row (one hour) per client and route. Refusing it
  // would refuse every rate-limited read, so while frozen it skips reads.
  RateLimitGuard: DIVERTED,
  // Consumes from the same counter store for a browser agent's requests, on
  // admin GET routes. The founder's 3A answer named the rate limiter; this guard
  // uses the same store, so the same decision covers it in substance, but it
  // was not named to him (the planner will confirm).
  WebMcpBudgetGuard: DIVERTED,
  PartnerCredentialGuard:
    'allowed, because it only bumps last_used_at, best effort, and no GET route uses it',
  PlayIntegrityGuard:
    'allowed, because it consumes a challenge nonce on money routes only, and no GET route uses it',
};

/**
 * Functions that invoke a start-up hook by its variable name, each read by
 * hand. Writers: `persistLastGood` (saves the table), `loadExchangeRates`
 * (the cold-failure ops alert), `tellSink`, `loadDays` and `fetchBotFxRates`
 * (Bank of Thailand health rows and alert), `reportFallbackFxScreen` and
 * `screenedExchangerateApiTable` (fallback screening rows and alert). Readers:
 * `lastGoodExchangeRates`, `jumpReferenceTable` (load the stored table) and
 * `getFxRatePersistence`. Setters: the three `configure*` functions.
 */
const DIRECT_HOOK_FUNCTIONS: string[] = [
  'fx/bot-fx-rates.ts#configureBotFxOutcomeSink',
  'fx/bot-fx-rates.ts#fetchBotFxRates',
  'fx/bot-fx-rates.ts#loadDays',
  'fx/bot-fx-rates.ts#tellSink',
  'fx/fallback-fx-sanity.ts#configureFallbackFxScreenSink',
  'fx/fallback-fx-sanity.ts#reportFallbackFxScreen',
  'fx/fx-rate-persistence.ts#configureFxRatePersistence',
  'fx/fx-rate-persistence.ts#getFxRatePersistence',
  'utils/helper.ts#jumpReferenceTable',
  'utils/helper.ts#lastGoodExchangeRates',
  'utils/helper.ts#loadExchangeRates',
  'utils/helper.ts#persistLastGood',
  'utils/helper.ts#screenedExchangerateApiTable',
];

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

  it('refuses in the gate exactly the handlers classified `refused`', () => {
    const listed = MAINTENANCE_REFUSED_GET_ROUTES.map((r) => r.handler).sort();
    expect(listed).toEqual(refusedHandlers());
  });

  it('lists each refused route under the path the booted app serves', () => {
    for (const entry of MAINTENANCE_REFUSED_GET_ROUTES) {
      const route = inventory.routes.find(
        (r) =>
          r.method === 'GET' &&
          `${r.controller}.${r.handler}` === entry.handler,
      );
      expect(route).toBeDefined();
      expect(asGatePath(route!.path)).toBe(entry.path);
    }
  });

  it('keeps every held and diverted route out of the gate list', () => {
    const open = [
      ...handlersOf('held elsewhere (#6428)'),
      ...handlersOf('diverted while frozen (#6406 3A)'),
    ];
    for (const key of open) {
      expect(
        MAINTENANCE_REFUSED_GET_ROUTES.some((r) => r.handler === key),
      ).toBe(false);
    }
  });

  it('keeps the gate list short: refusing a read is the exception', () => {
    expect(MAINTENANCE_REFUSED_GET_ROUTES).toHaveLength(15);
  });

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
    expect(count('saves the exchange-rate cache (#6406)')).toBe(5);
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
      '/point/quests-live',
    ]) {
      const route = reads.find((r) => asGatePath(r.path) === path);
      expect(route).toBeDefined();
      const key = `${route!.controller}.${route!.handler}`;
      // Unclassified because the scan does not flag it: it reaches no write,
      // no named sink and no counter.
      expect(foundByHandler.has(key)).toBe(false);
      expect(key in CLASSIFICATION).toBe(false);
    }
  });

  describe('the FX seam, a named sink', () => {
    it('classes every GET handler that reaches it as refused, held or FX store', () => {
      const reaching = found.filter((w) => w.writes.includes(FX_SNAPSHOT_KIND));
      expect(reaching.length).toBeGreaterThan(4);
      const wrong = reaching
        .map((w) => `${w.controller}.${w.handler}`)
        .filter(
          (key) =>
            ![
              'refused',
              'held elsewhere (#6428)',
              'saves the exchange-rate cache (#6406)',
            ].includes(CLASSIFICATION[key]),
        );
      expect(wrong).toEqual([]);
    });

    it('lets the FX store class hold the FX write and nothing else', () => {
      // `MemberMergeController.preview` also writes a read-audit row (it is an
      // admin read of personal data). It is the one named exception: no other
      // route of the class may carry an audit row, so a future one fails here.
      const WITH_AUDIT_ROW = ['MemberMergeController.preview'];
      for (const key of FX_STORE_ROUTES) {
        const writes = foundByHandler.get(key)?.writes ?? [];
        expect(writes).toEqual(
          WITH_AUDIT_ROW.includes(key)
            ? ['.appendRead(', FX_SNAPSHOT_KIND]
            : [FX_SNAPSHOT_KIND],
        );
      }
    });

    it('keeps the sink list equal to the exported functions that reach the hooks', () => {
      const hookFiles = (file: string) =>
        file === 'utils/helper.ts' || file.startsWith('fx/');
      const exportedReachers = scanFunctionsReaching(
        FX_HOOK_PATTERN,
        (i) => i.file === 'utils/helper.ts' && i.exported,
      )
        .map((w) => w.handler)
        .sort();
      // The exported rate functions of helper.ts: each is a named sink.
      expect(exportedReachers).toEqual([
        'convertToTHB',
        'convertToUSD',
        'convertToUSDWithSource',
        'fetchExchangeRates',
        'rateCurrencyUSD',
      ]);
      for (const name of exportedReachers) {
        expect(FX_SEAM_SINKS as readonly string[]).toContain(name);
      }
      // The two internal entry points are named too.
      expect(FX_SEAM_SINKS).toContain('fetchExchangeTable');
      expect(FX_SEAM_SINKS).toContain('refreshExchangeRates');
      // Every function that invokes a hook itself, by variable name, anywhere
      // in the API: all of them are in helper.ts or fx/, and the list is
      // pinned, so a new caller shows here.
      const direct = scanFunctionsReaching(FX_HOOK_PATTERN, () => true).filter(
        (w) => w.chain.length === 1,
      );
      expect(direct.filter((w) => !hookFiles(w.file))).toEqual([]);
      expect(direct.map((w) => `${w.file}#${w.handler}`).sort()).toEqual(
        DIRECT_HOOK_FUNCTIONS,
      );
    });

    it('flags a new caller of the exported hook functions of fx/ outside helper.ts and fx/', () => {
      // The three exports of fx/ that reach a persistence hook.
      const exportedFxReachers = scanFunctionsReaching(
        FX_HOOK_PATTERN,
        (i) => i.file.startsWith('fx/') && i.exported,
      )
        .map((w) => w.handler)
        .sort();
      expect(exportedFxReachers).toEqual(
        expect.arrayContaining([
          'fetchBotFxRates',
          'getFxRatePersistence',
          'reportFallbackFxScreen',
        ]),
      );
      const callers = scanFunctionsReaching(
        /(?<![.\w])(?:fetchBotFxRates|reportFallbackFxScreen|getFxRatePersistence)\(/g,
        () => true,
      ).filter(
        (w) =>
          w.chain.length === 1 &&
          w.file !== 'utils/helper.ts' &&
          !w.file.startsWith('fx/'),
      );
      expect(callers.map((w) => `${w.file}#${w.handler}`)).toEqual([]);
    });
  });

  describe('the guards that write on every request', () => {
    it('classifies every guard, interceptor or middleware the scan flags', () => {
      const names = new Set(scanRequestPathWriters().map((w) => w.controller));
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

    it('counts the GET routes each counter guard sits on', () => {
      const onGet = (guard: string) =>
        inventory.routes.filter(
          (r) => r.method === 'GET' && r.guards.includes(guard),
        ).length;
      expect(onGet('RateLimitGuard')).toBeGreaterThan(50);
      expect(onGet('WebMcpBudgetGuard')).toBeGreaterThan(5);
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
  @Get('fx') fx() { return this.svc.price(); }
}
export class NotAController {
  @Get('nope') nope() { return this.save(); }
  save() { return this.model.create({}); }
}
`,
    );
    write(
      'g.guard.ts',
      `
export class GGuard {
  canActivate() { return this.store.tryConsume('k', 1, 1, 1); }
}
export class QuietGuard {
  canActivate() { return this.store.peek('k', 1, 1); }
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
  price() { return convertToTHB('USD', 1); }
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

  it('counts a call to a named FX sink and to the counter store as writes', () => {
    expect(byHandler().get('fx')?.writes).toEqual(['fx snapshot']);
    const guards = new Map(
      scanRequestPathWriters(dir).map((w) => [w.controller, w.writes]),
    );
    expect(guards.get('GGuard')).toEqual(['.tryConsume(']);
    expect(guards.has('QuietGuard')).toBe(false);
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
