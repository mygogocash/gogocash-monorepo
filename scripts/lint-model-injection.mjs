#!/usr/bin/env node
/**
 * The data-access layer rule (Neon move, S1.5, #6395): in a module that has
 * moved behind the layer, only its MongoDB adapter files may reach MongoDB.
 *
 * A file of a listed module may not refer to `InjectModel`,
 * `InjectConnection`, `getModelToken`, `getConnectionToken`,
 * `mongoSessionOf` (the MongoDB session inside a transaction token,
 * `apps/api/src/data-access`), `isMongoDuplicateKey` or `duplicateIn` (the
 * duplicate-key helpers there, #6557) or `isDuplicateKeyError` (the older
 * helpers that read 11000 for a service, #6557 review), nor call `.save(`
 * (#6557 Q1A: ports return plain rows and write through intent methods),
 * unless its name ends in `.mongo.adapter.ts` (the adapter) or it is a test
 * file. Other document writes (`updateOne` or `deleteOne` called on a
 * document) are outside the `.save(` rule. Nor may it hold
 * MongoDB's duplicate-key code as a numeric literal, 11000 or 11001 in any
 * spelling (#6557): an adapter reads it, and a service catches
 * `DuplicateKeyError` inside a transaction or reads a port's named result
 * outside one. Test support under a `testing/` folder may hold the codes (an
 * in-memory stand-in for MongoDB raises MongoDB's own error), not the names.
 * The Postgres helpers `postgresClientOf`, `isPostgresUniqueViolation` and
 * `postgresDuplicateIn` are the mirror (#6408): a `*.postgres.adapter.ts`
 * may use them, a `*.mongo.adapter.ts` may not, and any other non-test file
 * of a listed module may use neither. The named exceptions stay as they are.
 * A named exception lets one file keep one reference (matched on its text,
 * such as `@InjectModel(Point.name)`, or the code, `11000`) until the ticket
 * that moves it; each exception names that ticket, and an exception that no
 * longer matches is a finding. Files are parsed with the TypeScript compiler
 * (the root `typescript` package, as apps/api/src/audit/transaction-inventory.ts
 * does), so comments, strings, template literals and regular expressions
 * cannot hide or fake a reference. A file that does not parse is a finding: a
 * syntax error could hide one.
 *
 * Covered: any reference to one of the refused names other than its own
 * import specifier (#6395 Part 4 review 2). That is the name, or a local
 * name from `import { InjectModel as IM }`, wherever it appears: a call, a decorator,
 * a bare value, a cast, `!`, `satisfies`, a default, an array element, a
 * return, `new`, `typeof`, a shorthand property or an export. A member of
 * that name on any object is a reference too, since the scan cannot tell a
 * namespace from another object (`counters.getModelToken` is a finding):
 * `nm.InjectModel`, `import x = nm.InjectModel`, and the key of a
 * destructuring, whether a declaration (`const { InjectModel: x } = nm`,
 * also of `require(...)`) or an assignment (`({ InjectModel: x } = nm)`, a
 * for-of or for-in head, or a target nested in one), with a plain, quoted or
 * computed key. And a string or template literal that is exactly one of the
 * names is a finding wherever it is a value (#6395 Part 4 review 3):
 * `nm['InjectModel']` (also inside brackets, `as`, `<T>`, `satisfies` or
 * `!`), `Reflect.get(nm, 'InjectModel')`, and the value of any variable,
 * default, field, enum member, loop or initializer that a key is later read
 * from, so no value holder can carry a key past the scan. So an alias is
 * refused where it takes the name, and its own uses are not findings again. A
 * reference that is called, also through brackets, a comma, a cast, `!`,
 * `satisfies`, `.bind(...)`, `.call(` or `.apply(`, is reported as a call
 * (`getModelToken(`, `@InjectModel(`); any other as the bare name. A key that
 * declares something (`{ InjectModel: 1 }` or `{ 'InjectModel': 1 }` that is
 * not an assignment target, a class or interface member, an enum member, a
 * JSX attribute), a module path, a literal type (`Pick<T, 'InjectModel'>`),
 * and a local declaration's own name are not references. For `.save(`: a call
 * to a property access named `save` (`doc.save()`, `doc?.save()`,
 * `doc.save?.()`, `(doc as any).save()`, `super.save()`), an element access
 * with `'save'` or `` `save` `` (`doc['save']()`, `doc?.['save']()`) or with
 * a `const` whose initializer is `'save'` or `` `save` `` (`const k = 'save';
 * doc[k]()`), through brackets, casts, `!`, `satisfies`, a comma (`(0,
 * doc.save)()`), `.call(` (`doc.save.call(...)`), `.apply(`
 * (`doc.save.apply(...)`) or `.bind(` (`doc.save.bind(...)`, whether called at
 * once or stored). Bare `save()`, `'save'` as a string or property key, and
 * uncalled reads of `.save` are allowed, as are `.mongo.adapter.ts` and test
 * files.
 *
 * Not covered: a string token that is not one of the names
 * (`@Inject('XModel')`); a name built at run time (`nm['Inject' + 'Model']`,
 * a template with a substitution, a string read from outside the file); a
 * name taken from a declaration rather than a value, each of which can still
 * reach `nm[k](tx)`: an object key (plain, quoted or computed) read back
 * with `Object.keys` or for-in, an enum's reverse mapping
 * (`enum E { InjectModel }` then `nm[E[0]]`), a method name read with
 * `Object.getOwnPropertyNames`, a function's `.name`, a regular expression's
 * `.source`, and JSX text passed as children; and a barrel file outside the
 * listed modules that re-exports one of the names under another name (only
 * the imported name is seen). For `.save(`: `Reflect.apply(doc.save, ...)`
 * and `Reflect.get(doc, 'save')`; destructuring (`const { save } = doc;
 * save()`); a `'save'` const imported from another file, a const copied from
 * another const (`const k = 'save'; const k2 = k; doc[k2]()`), or a key held
 * in a `let`, `var`, parameter, property or function, or built at run time;
 * a tagged template (`` doc.save`...` `` or `` doc[tag`save`]() ``); `.bind(`,
 * `.call(` or `.apply(` reached by element access (`doc.save['call'](doc)`)
 * or alias (`const s = doc.save; s()`); and other document writes
 * (`doc.updateOne(...)` or `doc.deleteOne(...)`). For
 * the duplicate-key codes: a code built at
 * run time (`10999 + 1`, `Number('11000')`), a string or bigint, and a read
 * of the error by another field (`codeName === 'DuplicateKey'`, a match on
 * `E11000` in its message), and a code or helper imported from a file the
 * scan does not read (`import { DUPLICATE_KEY } from 'src/common/...'`, a
 * helper under a name other than the refused ones).
 *
 * The files of a module are scanned in name order, so which file an
 * exception's first match lands in is the same on every file system.
 *
 * An exception's text is the call with its whitespace and a trailing comma
 * removed (for a reference that is not called, the reference's own text, the
 * same way), so Prettier's line breaks do not change it. The list started
 * empty in Part 1; each module is added in the Part that moves it, so the
 * check only ever holds what has moved.
 *
 * An entry is a folder under apps/api/src, or one source file (#6402). A
 * folder covers that folder only, including the folders inside it, so
 * `admin/scope` does not cover the rest of `admin` (`admin/discover` is
 * already one such entry). A single file is scanned on its own; `readdir`
 * on a file is not how a file entry is read. Listing a folder together with
 * an entry inside it (`admin` and `admin/scope`, or `admin` and
 * `admin/admin.service.ts`) is a finding: the folder already covers the
 * nested entry, and listing `admin` would also cover modules that have not
 * moved. A listed file that is not on disk is a finding, as a missing
 * folder is.
 *
 * Usage:
 *   node scripts/lint-model-injection.mjs              # apps/api/src, the list below
 *   node scripts/lint-model-injection.mjs --root <dir> --module <name> ...  # tests
 * Exit 0 when clean, 1 with one line per finding.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ts = createRequire(import.meta.url)('typescript');

/**
 * What is behind the layer: a folder under apps/api/src, or one source file.
 * A nested folder such as `admin/discover` is only that folder.
 */
export const MODULES_BEHIND_THE_LAYER = Object.freeze([
  // #6395 Part 3
  'countries',
  'app-chrome',
  'home-layout',
  // #6395 Part 4
  'app-open-popup',
  'floating-widget',
  // #6395 Part 5: the permit collection only (the Point ledger is an exception below)
  'ads',
  // #6557 Q1B-2
  'admin/discover',
  // #6396 Part 1
  'media',
  'fx',
  // #6396 Part 2. User reads stay on the named exceptions below (#6399).
  'product-access',
  // #6400 Part 1
  'problem-report',
  // #6400 Part 25a: the Resend webhook. Its inbox (Part 3), its outcome
  // writes to the two email ledgers and the member ledger read are behind
  // ResendWebhookPort. NotificationDelivery and OpsAlertDelivery are owned by
  // other modules and injected only inside the adapter (#6402 question 2,
  // option A). #6400 Part 25b: the address mark's User reads and writes are
  // behind the same port, User injected only inside the adapter; no named
  // exception.
  'email/resend-webhook',
  // #6468 Part 1: member notes and saved replies. The other models in this
  // folder stay named exceptions until their own parts.
  'support-inbox',
  // #6399 Part 1
  'member-sign-in',
  // #6396 Part 3. #6396 Part 9: FeeRate, LegalDocument, User and Withdraw,
  // owned by other modules, are injected only inside the two adapters
  // (MarketAvailabilityPort, MarketsSummaryPort; #6402 question 2, option
  // A). No named exception.
  'market-availability',
  // #6396 Part 6
  'flash-sale',
  'programme-rules',
  // #6396 Part 7: draft and publish. acceptTerms and the two reads it shares
  // (findCurrentRow, assertActiveDefinition) stay on the service until Part 8.
  'legal-documents',
  // #6399 Part 3: consent and export. #6399 Part 4: the gather's 20 reads of
  // other modules' records, in its own adapter (option A, no exception).
  'pdpa',
  // #6399 Part 2
  'play-integrity',
  // #6397 Part 1
  'share',
  'golink',
  'compare',
  'shop-links',
  // #6397 Part 2
  'saved',
  // #6397 Part 3. Offer, Deeplink, FeeRate and PartnerFeedBaseline are
  // owned by other modules and injected only inside the adapter.
  'optimise',
  // #6396 Part 5
  'auth-provider-availability',
  // #6396 Part 4
  'common/scheduler-lock',
  // #6401 Part 3. Part 11 moved the last calls behind the layer: no
  // exception is left for this folder.
  'ops-alert',
  // #6398 Part 1.
  'tracking-tap',
  // #6398 Part 3. Offer, Deeplink and FeeRate are owned by other modules and
  // injected only inside the adapter.
  'impact',
  // #6399 Part 0c: member lookup's only model was User, and that read is on the port.
  'admin/member-lookup',
  // #6465 Part 11: the whole involve folder. It replaces six file entries:
  // the three small services of #6398 Part 3, the tracking-liveness service
  // and persist helper of #6398 Part 4 PR B, and the conversion ingest of
  // #6466 Part 4. InvolveService injects ports only. What stays outside the
  // layer until #6398 and #6466 finish (the ingest's and the flagged-programme
  // hold's model injections, and the catalogue sync's session bridge) is a
  // named exception below, each naming the ticket that removes it.
  'involve',
  // #6398 Part 4
  'accesstrade',
  // #6398 Part 6. Offer is owned by the offer module and injected only inside
  // the adapter.
  'gototrack',
  // #6398 Part 7: partner registry, credentials, ingest receipts, breaker
  'partner',
  // #6398 Part 8. Explore and commission-xtra sync read and write only through
  // InvolveXtraPort; Offer and FeeRate are injected only inside the adapter.
  'involve-xtra',
  // #6398 Part 7a: the catalogue visibility and cap-currency helpers only
  // (other affiliate files stay out until Part 7b).
  'affiliate/catalogue-visibility.ts',
  'affiliate/cap-currency-guard.ts',
  // #6398 Part 7b, PR B: the mint target read and the catalogue auto-return
  // go through AffiliateCataloguePort.
  'affiliate/affiliate-tracking.service.ts',
  'affiliate/catalogue-auto-return.service.ts',
  // #6398 Part 7c, PR B: the backup partner and the programme auto-live go
  // through the same port. Its adapter injects Brand beside Offer.
  'affiliate/backup-partner.ts',
  'affiliate/programme-auto-live.service.ts',
  // #6398 Part 8, PR B: the multi-link rate refresh goes through the same
  // port. Its adapter injects FeeRate (optional) for the Manual fee flag.
  'affiliate/multi-link-rate-refresh.service.ts',
  // #6397 Part 5, the last Part of the catalogue modules for sponsor. Every
  // sponsor service reads through a port, and the models are injected only
  // inside the sponsor adapters, so no named exception is needed.
  'sponsor',
  // #6401 Parts 10a and 10b: TasksService reads and writes only through
  // TasksPort. The resolver script's store keeps its exceptions below.
  'tasks',
  // #6767 (stage-1 codemod)
  'admin/tracking-test-orders',
  // #6403 Part 2b-2: one file. The daily points run (TasksService) reads and
  // writes only through DailyPointsPort; the rest of point/ has not moved.
  'point/tasksService.ts',
  // #6403 Part 12a: one file. The quest media clean-up journal reads and
  // writes only through QuestMediaCleanupPort; QuestMediaWriteCommand and
  // Quest are read inside the adapter (#6402 question 2, option A).
  'point/quest-media-cleanup.service.ts',
  // #6403 Part 13a-1
  'point/quest-task-catalog.service.ts',
  'point/quest-task-insights.service.ts',
  // #6403 Part 12b-2: one file. The quest media writer reads and writes the
  // command journal and the quest only through QuestMediaWritePort; the
  // quest commit runs on the caller's transaction token.
  'point/quest-media-write.service.ts',
  // #6403 Part 13a-2: the auto-close cron reads its candidates only through
  // QuestAutoClosePort.
  'point/quest-auto-close.cron.ts',
  // #6403 Part 12c: one file. The quest media QA status and acceptance
  // clean-up read and write the command, the quest and the tombstones only
  // through QuestMediaQaPort.
  'point/quest-media-qa.service.ts',
  // #6403 Part 13b-1: the publish preflight reads quests and offers only
  // through QuestRevisionPort. quest-revision.service.ts moves in Part 13b-2.
  'point/quest-revision-preflight.service.ts',
  // #6403 Part 13b-2: the revision service reads quests and offers and
  // writes its drafts and publications only through QuestRevisionPort.
  'point/quest-revision.service.ts',
  // #6403 Part 9a: one file. Quest-task awards read and write only through
  // QuestTaskAwardsPort. The rest of quest-task-engine/ has not moved, and
  // quest-referral-earnings.service.ts stays founder-locked.
  'quest-task-engine/quest-task-progress.service.ts',
  // #6402 Part 9: the admin notification inbox. Withdraw, Offer, User,
  // Deeplink, Conversion and MissionOrder are owned by other modules and
  // injected only inside the adapter (#6402 question 2, option A).
  'admin/notifications',
  // #6402 Part 9b: the admin GoGoPass reads. Membership is admin's own;
  // GoGoPassBenefitRedemption and Point are owned by other modules and
  // injected only inside the adapter (#6402 question 2, option A).
  'admin/gogopass',
  // #6402 Part 7: the admin member page's timeline and Messages reads. User,
  // UserMyCashback, Withdraw, Conversion, WalletAdjustment, Point, FeeRate
  // and NotificationDelivery are owned by other modules and injected only
  // inside the two adapters (#6402 question 2, option A).
  'admin/member-activity',
  // #6402 Part 8: the admin universal search. Conversion, MissionOrder,
  // TrackingTap, Withdraw and WalletAdjustment are injected only inside the
  // adapter; members are read through UserReadPort (#6402 question 2, option A).
  'admin/universal-search',
  // #6402 Part 8: one file. The closed-beta invite sender reads a member by
  // email only through ClosedBetaInvitePort; the rest of admin/ has not moved.
  'admin/closed-beta-invite.service.ts',
  // #6402 Part 6: the admin member summary, the palette lookup and the
  // withdrawal detail. Conversion, Withdraw and MissionOrder are owned by
  // other modules and injected only inside the three adapters; members are
  // read through UserReadPort (#6402 question 2, option A).
  'admin/member-summary',
  'admin/lookup',
  'admin/withdrawal-detail',
  // #6402 Part 41: the brand match, Find a campaign, the catalogue coverage
  // and commission management. Offer, Brand and FeeRate are owned by other
  // modules and injected only inside the four adapters (#6402 question 2,
  // option A).
  'admin/brand-match',
  // #6402 Part 40b: every production file in admin/brand-pages reads and
  // writes through BrandPagesPort. Offer, Brand, Coupon and FeeRate stay in
  // the adapter only (#6402 question 2, option A).
  'admin/brand-pages',
  // #6402 Part 39: the admin brand grouping folder (the grouping, Part 37;
  // the join, Part 38; the Involve duplicate reads and holds, Part 39).
  // Offer, Brand and BrandRoute are owned by other modules and injected only
  // inside the two adapters (#6402 question 2, option A).
  'admin/brand-grouping',
  'admin/find-campaign',
  'admin/affiliate-catalog',
  'admin/commission-management',
  // #6404 Part 5: the whole customer-billing folder. Part 1b moved the
  // billing service, the GoGoPass index readiness check, the ledger writer
  // and the ledger's member reader; Part 6 the entitlement service (the pilot
  // slots, the RevenueCat app user id and the paid membership); Part 5 the
  // RevenueCat webhook's inbox and the hourly entitlement refresh's two
  // reads. User, Membership, MembershipTier and Quest are owned by other
  // modules and injected only inside the adapters (#6402 question 2, option
  // A). The in-memory stand-ins under `testing/` hold only the duplicate-key
  // code, which test support may.
  'customer-billing',
  // #6402 Part 25b: the admin search folder. The featured terms and the
  // blacklist are behind SearchTermsPort (Part 25a), the rules behind
  // SearchRulesPort. Offer is owned by the offer module and injected only
  // inside the rules adapter (#6402 question 2, option A).
  'admin/search',
  // #6402 Part 22b: the admin subscriptions and their plans. SubscriptionPlan
  // and Subscription are injected only inside the two adapters; members are
  // read through UserReadPort. The plan saves' activity event is the one
  // named exception below.
  'admin/subscriptions',
  // #6402 Part 11b: the admin dashboard. Its member, money, and catalogue
  // and engagement reads are behind three ports (Parts 10, 11 and 11b);
  // User, UserMyCashback, Conversion, Withdraw, FeeRate, Quest, Deeplink,
  // Offer, FavoriteOffer and Point are owned by other modules and injected
  // only inside the three adapters (#6402 question 2, option A).
  // `dashboard-index.migration.ts` takes a raw collection and injects
  // nothing; #6407 decides on it.
  'admin/dashboard',
  // #6402 Part 26: the admin category order. Category is owned by the offer
  // module and injected only inside the adapter (#6402 question 2, option
  // A). The Plan's Part 26 also named `admin/discover`, listed since #6557.
  'admin/category-order',
  // #6402 Part 23b: the admin credit scores and the member's own rating.
  // Their reads (Part 23a) and writes are behind CreditScoresPort.
  // CreditScoreConfig, CreditScoreAudit and Membership are admin's own; User
  // and Conversion are owned by other modules. All five are injected only
  // inside the adapter (#6402 question 2, option A).
  'admin/credit-scores',
  // #6402 Part 21b: the admin membership tiers and memberships (Part 21,
  // MembershipPort) and the membership summary (Part 21b,
  // MembershipSummaryPort). Membership and MembershipTier are admin's own;
  // User and GoGoPassBillingEvent are owned by other modules. All four are
  // injected only inside the two adapters (#6402 question 2, option A). The
  // tier writes' activity event is the one named exception below.
  // `membership-tier-assignment-migration.ts` is a one-off backfill CLI that
  // builds its own models with `mongoose.model` and injects nothing (Plan
  // line 256).
  'admin/membership',
  // #6402 Part 34: the whole admin missing-orders folder. The claim reads,
  // the hand-off and the note (Part 33), the partner tracer's reads and the
  // partner record sync's reads and compare-and-set (Part 34) are behind
  // MissingOrdersPort; MissionOrder, Offer, User, Conversion, FeeRate,
  // Deeplink, GototrackActivationEvent and TrackingTap are owned by other
  // modules and injected only inside the adapter (#6402 question 2, option
  // A). The two claim writes' activity row is the one named exception below.
  'admin/missing-orders',
  // #6402 Part 30: the admin Shops page and its Commissions Xtra import. The
  // shop links, programmes, order counts and feed are behind ShopLinksPort;
  // ShopLink is admin's own, Offer, Conversion and InvolveShop are owned by
  // other modules, and all four are injected only inside the adapter (#6402
  // question 2, option A). The import's activity event is the one named
  // exception below. `shop-link-index.migration.ts` takes a raw database
  // handle and injects nothing. (The `shop-links` entry above is the member
  // folder of #6397, another path.)
  'admin/shop-links',
  // #6402 Part 31: the admin partner lists ("accept this list"). The partner
  // baselines are behind PartnerListsPort; PartnerFeedBaseline is owned by
  // the affiliate module and injected only inside the adapter (#6402
  // question 2, option A). An accept runs on TransactionPort.run; its
  // activity row is the one named exception below.
  'admin/partner-lists',
  // #6402 Part 31: the admin Tracking Links page. The links and the offer
  // names are behind TrackingLinksPort; Deeplink and Offer are owned by other
  // modules and injected only inside the adapter (#6402 question 2, option
  // A). No named exception.
  'admin/tracking-links',
  // #6402 Part 32: the admin stuck mint reservations page and its auto-clear
  // sweep. The reservations and the cached tracking links are behind
  // StuckReservationsPort; Deeplink and the reservations' raw collection are
  // owned by the involve module and reached only inside the adapter (#6402
  // question 2, option A). An adoption and a clear run on
  // TransactionPort.run; their activity event is the one named exception
  // below.
  'admin/stuck-reservations',
  // #6405 Part 2: the Transactions page, its flag route and the flag-market
  // backfill. The conversions, withdrawals, MyCashback accounts and flag
  // events are behind TransactionsPort; all four models are owned by other
  // modules and injected only inside the adapter (#6402 question 2, option A).
  // No named exception.
  'admin/transactions',
  // #6405 Part Q1a: the withdrawal fee coupon admin routes. The coupons, their
  // standing uses (redemptions) and their withdrawals' currency are behind
  // WithdrawFeeCouponsPort; the three models are injected only inside the
  // adapter (#6402 question 2, option A). A create and an edit run on
  // TransactionPort.run; their activity event is the one named exception
  // below.
  'admin/withdraw-fee-coupons',
  // #6405 Part Q1b: the admin MyCashback claim. The link codes, the
  // MyCashback accounts a contact names and the member links are behind
  // AdminMyCashbackClaimPort; the three models are injected only inside the
  // adapter. A verify runs on TransactionPort.run; its activity event is the
  // one named exception below.
  'admin/mycashback-claim',
  // #6402 Part 16: the admin session service (refresh chains, the account
  // generation). The admin rows and the refresh chains are behind
  // AdminSessionPort; UserAdmin and AdminRefreshChain are injected only
  // inside the adapter, and nothing here is a named exception.
  'admin/session',
  // #6402 Part 14: the whole admin user-admin folder. The admin accounts of
  // UserAdminService (the sign-in, the profile, changing one's own password,
  // register and the roster methods) are behind AdminAccountsPort, and the
  // sign-in lockout's streaks behind AdminLoginLockoutPort (Part 16, which
  // listed that file alone until this Part); only the adapters hold the
  // UserAdmin model or the connection. Changing a password hands its run's
  // session to the audit row: the one named exception below.
  'admin/user-admin',
  // #6402 Part 14: the rejection-reason routes. The saver labels' admin read
  // is behind AdminAccountsPort; the note maps belong to the involve module's
  // RejectionReasonService. No named exception.
  'admin/rejection-reasons',
  // #6402 Part 18: the admin role catalog. AdminRoleService reads and writes
  // the catalog and the holder counts through AdminRolesPort; only the
  // adapter holds the AdminRoleRecord and UserAdmin models, and a catalog
  // change runs on TransactionPort.run. The change's activity row is the one
  // named exception below.
  'admin/roles',
  // #6402 Part 18b: the admin scope folder. AdminScopeService reads and seeds
  // the admin regions and reads the stored scope of the admin a token names
  // only through AdminScopePort; only the adapter holds the AdminRegion and
  // UserAdmin models (AdminScopeModule still exports them for the countries
  // adapter). No named exception.
  'admin/scope',
  // #6403 Part 4: one file. Registration reads and writes go through
  // AccountRegistrationPort. User stays for the referral helpers, and the
  // compensating path still reads 11000 (the exceptions below). The rest of
  // quest-task-engine has not moved.
  'quest-task-engine/account-registration.service.ts',
  // #6403 Part 9b, remainder: one file. Every conversion, journal, quarantine
  // and merchant-order claim read and write goes through
  // ConversionLifecyclePort. The service still opens the lifecycle
  // transaction and reads 11000 on its retry paths (the exceptions below).
  'quest-task-engine/conversion-lifecycle.service.ts',
  // #6403 Part 3 PR B, slice A: the source fence and config inspection.
  'quest-task-engine/quest-revision-fence.service.ts',
  'quest-task-engine/quest-task-state-inspector.service.ts',
  // #6403 Part 3c-1, slice C: the outbox drain. The award inside its
  // transaction still takes the native session (the exception below).
  'quest-task-engine/quest-outbox-consumer.service.ts',
  // #6403 Part 3c-2, slice B: the reconciliation. Its quarantine, transition
  // and cursor reads and writes and the #3106 cashback lock go through
  // QuestReconciliationPort.
  'quest-task-engine/quest-reconciliation.service.ts',
  // #6403 Part 9c, PR B: the admin referral earnings read. Its quest,
  // progress, name and awaiting-phone reads go through
  // QuestReferralEarningsPort.
  'quest-task-engine/quest-referral-earnings.service.ts',
  // #6403 Part 9d, PR B: the module wiring. The programme reads of the four
  // referral provider factories (the friend-joined hold, the window, the
  // bonus switch and the V2 start line) go through QuestReferralProgrammePort.
  'quest-task-engine/quest-task-engine.module.ts',
  // #6403 Part 6: the provisional-score engine. Quest, Conversion, Point and
  // Offer are owned by other modules and injected only inside the engine
  // adapter. The read service, the worker and the prize confirmation stay
  // out until their own parts. The point-gap lease stays on the application
  // clock inside the adapter.
  'quest-provisional-score/quest-provisional-score.service.ts',
  'quest-provisional-score/quest-provisional-score.point-refresh.ts',
  // #6403 Part 5: four files. The read service reads through
  // QuestProvisionalScoreBoardPort; the prize check, the coordinator and the
  // worker through QuestProvisionalScoreQueuePort, and the worker's drain runs
  // on TransactionPort.run. Quest, Conversion, the jobs, the leases, the score
  // states and the projections are injected only inside the two adapters. The
  // worker hands its run's session to the score service: the one named
  // exception below. The startup guard and the index files stay out until
  // their own parts.
  'quest-provisional-score/quest-provisional-score.read.service.ts',
  'quest-provisional-score/quest-prize-confirmation.service.ts',
  'quest-provisional-score/quest-provisional-score.coordinator.ts',
  'quest-provisional-score/quest-provisional-score.worker.ts',
  // #6403 Part 7: the operator evidence reads. Part 7b-1 moved the quest
  // reads and the window conversion scan onto the same port, and Part 7b-2
  // the score state reads and the legacy canary event and state seed. The
  // journal, cursor and remaining reconciliation slices still use the named
  // exceptions below.
  'quest-provisional-score/quest-provisional-score.operator-runtime.ts',
  // #6402 Part 17: one file and one folder. The admin invite and password
  // reset service reads and writes the admin accounts, the invite and reset
  // tokens and the invite states only through AdminInvitePort, and a reset
  // runs on TransactionPort.run; its audit row is the one named exception
  // below. UserAdmin, AdminToken and AdminInviteState are injected only
  // inside the adapter. The folder holds the two token and state schemas,
  // which inject nothing.
  'admin/admin-invite.service.ts',
  'admin/schemas',
  // #6464 Part 3: two files. The country save, the shop slug check and the
  // countries backfill read and write brands and programs only through
  // BrandCountriesPort; Brand and Offer are injected only inside the
  // adapter. The integrity session reaches the port as a token, so no named
  // exception is needed. The rest of brand/ waits for its own Parts (#6464
  // Part F lists the folder).
  'brand/brand-countries.service.ts',
  'brand/brand-countries-backfill.ts',
  // #6464 Part 2: one file. The brand save's category check reads the
  // category list only through BrandCategoryListPort; Category, owned by
  // another module, is injected only inside the adapter (#6402 question 2,
  // option A). No named exception.
  'brand/brand-category-resolver.ts',
  // #6402 Part 15: one file. The admin auth guard reads the stored identity
  // of the admin a token names only through AdminGuardAccountsPort, which a
  // global module (AdminGuardAccountsModule) provides once for the 30
  // modules that list the guard; the connection is injected only inside the
  // adapter (admin/user-admin, already listed). No named exception.
  'admin/jwt-auth-admin.guard.ts',
  // #6403 Part 8r: one file. The Daily Rewards claim and status read the
  // check-in rows through DailyCheckinPort, the Point row through PointPort,
  // and the member through DailyCheckinMemberPort; User is injected only
  // inside that adapter. No named exception. The store providers, which
  // choose the claim's stores from DATA_STORE, stay out until their own part.
  'daily-checkin/daily-checkin.service.ts',
  // #6399 Part 5: two files. The email OTP and re-authentication proof
  // services read and write only through EmailOtpPort and ReauthProofPort;
  // EmailOtpVerification and ReauthProof are injected only inside the two
  // adapters. The rest of auth (the sign-in service, the guard and the
  // rate-limit store) waits for its own Parts. No named exception.
  'auth/otp.service.ts',
  'auth/reauth-proof.service.ts',
  // #6399 Part 10: the member auth guard and the Telegram bot. The guard's
  // four User reads go through MemberGuardAccountsPort and the bot's login
  // read through TelegramMemberPort; User (owned by the user module) is
  // injected only inside their two adapters. `auth.service.ts` waits for
  // Part 11. No named exception.
  'auth/firebase-auth.guard.ts',
  'telegram-bot',
  // #6399 Part 11: the sign-in service. AuthService reaches its three
  // single-use stores only through SiweNoncePort, TelegramAuthReplayPort and
  // MobileAuthHandoffPort; SiweNonce, TelegramAuthReplay and
  // MobileAuthHandoff are injected only inside their three adapters, and the
  // duplicate-key read moved into the replay adapter. The unused Point
  // injection is gone. The rate-limit store waits for its own Part. No named
  // exception.
  'auth/auth.service.ts',
  // #6400 Part 24a: the notification folder. Its last member reads (User,
  // owned by the user module) moved into its own adapter,
  // NotificationMemberReadPort (#6402 question 2, option A). Every model is
  // injected only inside the folder's adapters. No named exception.
  'notification',
  // #6402 Part 3: the admin audit log. AdminActivityService reads and writes
  // the log only through AdminActivityPort; AdminActivityEvent is injected
  // only inside the adapter. A caller's MongoDB session reaches the port as
  // a token (open transaction) or as the session the insert goes on (idle).
  'admin/activity',
  // #6402 Part 44: eight admin folders that never held a model. Each is
  // DTOs, a controller or a service that reads through another module's
  // service, so listing them guards them against a model injected later. No
  // named exception.
  'admin/dto',
  'admin/feature-status',
  'admin/involve-quota',
  'admin/qa-seed',
  'admin/shop-orders-watch',
  'admin/summary',
  'admin/tracking-liveness',
  'admin/untagged-orders',
  // #6402 Part 44: the root admin service, as one file. Its model calls are
  // the money half (#6405) and a few offer calls; see the named exceptions
  // below. The roster, role, scope, catalogue and offer-review calls already
  // moved behind their ports.
  'admin/admin.service.ts',
  // #6463 Part 18: the whole offer module. Its services read and write only
  // through the offer ports (the browse, catalogue, category, coupon,
  // favorite, public CMS, search catalogue, storage, create, delete and
  // missing-order claim ports, the brand name lookup, the cashback-allowed,
  // top-brand and coupon insight ports, and the home feed). Brand reads use
  // BrandReadPort (#6464 Part 21). Deeplink, User, Quest, Conversion,
  // TrackingTap, InvolveCampaign, FeaturedSearchTerm, SearchBoostRule and
  // SearchBlacklist are read inside the offer adapters (#6402 question 2,
  // option A), so they take no named exception.
  // The one exception is the coupon activity bridge, below.
  'offer',
  // #6466 Part 12: the whole folder. Its last model read, the person-profile
  // sync's Conversion aggregation, goes through PersonProfileSyncPort; the
  // analytics outbox and the PostHog deletion queue moved in #6400 Parts 11
  // to 14. Models are injected only in the three adapters. No named
  // exception.
  'analytics',
  // #6400 Part 24b: three files. The outbox consumer's audience page and
  // email rows, the member feed's locale read and the admin email member
  // list read User through CampaignMemberReadPort, and the ops routing
  // roster reads UserAdmin through AdminEmailRosterPort, both in the
  // module's own adapters (#6402 question 2, option A). No named exception.
  // Part 24c moved notification-campaign.service.ts's five User reads (the
  // three audience counts, the reach counts and the deliverable email page)
  // to the same adapter, but the service still injects NotificationCampaignDoc
  // for the audience audit's raw database handle, so neither it nor the
  // folder can be listed until the audit moves.
  'notification-campaign/campaign-outbox-consumer.service.ts',
  'notification-campaign/campaign-updates.service.ts',
  'notification-campaign/admin-emails.service.ts',
  // #6467 Part 4: one file. The nightly funnel catch-up reads the converted
  // friends and their rows only through ReferralPort; ReferralVisit is
  // injected only inside the adapter. The funnel writes it hands on stay in
  // referral-member-step.ts until #6467 Parts 6 and 7. No named exception.
  'user/referral-step-advance.ts',
  // #6467 Part 7: one file. The visitor's summary reads, and the forget
  // deletes, a view's anonymous rows only through ReferralPort; the helper
  // builds the adapter over the visit model only when no port is passed.
  // No named exception.
  'user/referral-view-forget.ts',
  // #6405 Part 6a: one file. The member-merge compare sheet reads its eight
  // models only through MemberMergePort. The merge write, the record movers
  // and the late sweep stay out until their own Parts. No named exception.
  'admin/member-merge/member-merge-preview.service.ts',
  // #6405 Part 6b: one file. The merge write reaches the user, merge record,
  // withdrawal and membership rows only through MemberMergeWritePort, in
  // TransactionPort's run. Two named exceptions below hand the run's session
  // to the callers that still take one.
  'admin/member-merge/member-merge-write.ts',
  // #6405 Part 15b: one file. The release of a refused reward key reads and
  // writes its six models only through RewardKeyReleasePort, in
  // TransactionPort's run. One named exception below hands the run's session
  // to the activity event, which still takes one. The rest of admin/rewards
  // waits for its own Parts.
  'admin/rewards/reward-key-release.service.ts',
  // #6404 Part 7: the retained GoGoSpend erasure. The five Spend models are
  // injected only inside its adapter. No named exception.
  'user/spend-data-erasure.service.ts',
  // #6405 Part 8: three files. The payout shadow histogram counts and builds
  // its indexes only through PayoutShadowHistogramStorePort (the connection
  // is injected only inside its adapter), and the stablecoin withdraw fee
  // seed reads and writes FeeRate only through StablecoinWithdrawFeeSeedPort
  // (the model is injected only inside its adapter). The rest of withdraw/
  // waits for its own Parts. No named exception.
  'withdraw/mongo-payout-shadow-histogram.store.ts',
  'withdraw/payout-shadow-histogram.module.ts',
  'withdraw/stablecoin-withdraw-fee.seed.ts',
  // #6405 Part 20a, PR B: one file. The account-closure payout plan's
  // member, closure-key and saved-method reads go through
  // AccountClosurePayoutPort. Since Part 20b the daily sweep's read does
  // too, and the service injects no model. No named exception.
  'withdraw/account-closure-payout.service.ts',
  // #6405 Part 20b, PR B: one file. The cancel of a closure payout reads and
  // writes the members and the withdrawals only through
  // AccountClosurePayoutPort, in TransactionPort's run. Two named exceptions
  // below hand the run's session to the callers that still take one.
  'withdraw/account-closure-payout-cancel.ts',
  // #6405 Part 18: two files. The withdraw cronjob reads Conversion and
  // MissionOrder only through WithdrawCronjobPort, and the partner re-read
  // health reads and writes its rows only through PartnerRereadHealthPort
  // (each model is injected only inside its adapter). The archive upload
  // waits for its own PR. No named exception.
  'withdraw/cronjob/job.service.ts',
  'withdraw/cronjob/partner-reread-health.service.ts',
  // #6399 Part 12: one file. The member MyCashback claim reads the accounts,
  // links them and stores its email codes only through MyCashbackClaimPort;
  // MyCashbackClaimOtp, User and UserMyCashback are injected only inside its
  // adapter. The member check already reads through UserReadPort. No named
  // exception.
  'user/mycashback-claim.service.ts',
  // #6405 Part 15c: one file. The Rewards history, its summary and its
  // Given by list read the WalletAdjustment and User models only through
  // RewardsReadPort. The reward key store (Part 15b) stays out until its own
  // PR. No named exception.
  'admin/rewards/rewards.service.ts',
  // #6405 Part 19a: one file. The quest provisional-score re-pull takes,
  // renews, checkpoints and gives back its lease only through
  // QuestProvisionalScoreReconciliationPort. Three named exceptions keep the
  // Quest, Conversion and lease models for the reads, the write fence and the
  // backoff write until Part 19b.
  'withdraw/quest-provisional-score-reconciliation.service.ts',
  // #6467 Part 6: the funnel writes. The visit steps, the member steps, the
  // day tally, the link opens and the typed codes are written only through
  // ReferralPort; their models are injected only inside the adapter. The
  // share create and the conversion and erasure writes stay until #6467
  // Part 7. No named exception.
  'user/referral-visit.ts',
  'user/referral-member-step.ts',
  'user/referral-link-open.ts',
  'user/referral-code-entry.ts',
]);

/**
 * Calls allowed outside an adapter until a named ticket moves them:
 * { file: path under apps/api/src, call: the call's text up to its closing
 * parenthesis, such as '@InjectModel(Point.name)', ticket: '#N', why }.
 */
export const EXCEPTIONS = Object.freeze([
  {
    file: 'floating-widget/floating-widget.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: 'The replace writes its audit row with AdminActivityService.appendRequired, which still takes a MongoDB session, so the row commits in the transaction of the set write. The admin activity module moves behind the layer in #6402.',
  },
  {
    file: 'support-inbox/support-inbox.service.ts',
    call: '11000',
    ticket: '#6468',
    why: "The LINE auto-ack's record stays quiet on a duplicate key either of its writes throws (support-webhook step 81), as #6468 Part 6 left it. The inbound and echo stores read theirs in the store adapter since Part 9b; this last read moves when the auto-ack port answers that case by name.",
  },
  {
    file: 'tasks/legacy-reward-manifest-resolution.mongo.ts',
    call: '11000',
    ticket: '#6423',
    why: 'The legacy manifest resolver store, which only the kept operator script that resolves legacy reward manifests uses, reads a concurrent resolver command insert back as already written. The script stores move with the kept scripts in #6423; the #6401 Plan leaves them out.',
  },
  {
    file: 'tasks/legacy-reward-manifest-resolution.mongo.ts',
    call: '11000',
    ticket: '#6423',
    why: 'The same store reads a concurrent manifest insert back as already written, then compares the stored manifest with its own. It moves with the kept scripts in #6423.',
  },
  {
    file: 'legal-documents/legal-document.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: 'The draft and publish writes append their audit row with AdminActivityService.appendRequired, which still takes a MongoDB session, so the row commits in the same transaction. The admin activity module moves behind the layer in #6402.',
  },
  {
    file: 'legal-documents/legal-document.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: 'The draft and publish writes append their audit row with AdminActivityService.appendRequired, which still takes a MongoDB session, so the row commits in the same transaction. The admin activity module moves behind the layer in #6402.',
  },
  {
    file: 'legal-documents/legal-document.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: 'The draft and publish writes append their audit row with AdminActivityService.appendRequired, which still takes a MongoDB session, so the row commits in the same transaction. The admin activity module moves behind the layer in #6402.',
  },
  {
    file: 'legal-documents/legal-document.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: 'The draft and publish writes append their audit row with AdminActivityService.appendRequired, which still takes a MongoDB session, so the row commits in the same transaction. The admin activity module moves behind the layer in #6402.',
  },
  {
    file: 'legal-documents/legal-document.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: 'The draft and publish writes append their audit row with AdminActivityService.appendRequired, which still takes a MongoDB session, so the row commits in the same transaction. The admin activity module moves behind the layer in #6402.',
  },
  {
    file: 'legal-documents/legal-document.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: 'The draft and publish writes append their audit row with AdminActivityService.appendRequired, which still takes a MongoDB session, so the row commits in the same transaction. The admin activity module moves behind the layer in #6402.',
  },
  // #6466 Part 4. The Parts named are those of the #6466 Plan (comment 6936836884).
  {
    file: 'involve/conversion-ingest.service.ts',
    call: '@InjectModel(Conversion.name)',
    ticket: '#6466',
    why: 'The ingest still writes conversions itself under a session in the fence and transaction cluster (the transaction it opens and the session forms of the cashback lock and the take-back line), which moves in Part 11. The helper-wrapped writes and the legacy whole-row upsert, without a session, are behind ConversionIngestPort (Part 9), and so are the Keep and its note change (Part 10).',
  },
  {
    file: 'involve/conversion-ingest.service.ts',
    call: '@InjectModel(Offer.name)',
    ticket: '#6466',
    why: "The ingest's own catalogue reads (Part 4) and the forms without a session of the founder-locked withdraw/ helpers it handed the Offer model to (Part 9: the take-back line, the purchase-terms stamp and the upsize stamp) are behind ConversionIngestPort. It still hands the model to applyPartnerReversal in its session form, which moves in Part 11.",
  },
  {
    file: 'involve/conversion-ingest.service.ts',
    call: '@InjectModel(User.name)',
    ticket: '#6466',
    why: 'The member reads are behind UserReadPort (#6399, Part 8). The service still hands the model to applyPartnerReversal in its session form, which moves in Part 11 (the form without a session is behind ConversionIngestPort, Part 9), and builds the Mongo UserReadPort adapter over it when a construction by position passes no port.',
  },
  {
    file: 'involve/conversion-ingest.service.ts',
    call: '@InjectModel(GototrackActivationEvent.name)',
    ticket: '#6466',
    why: 'The activation reads are behind ConversionIngestPort (Part 7). The service keeps the optional model only as the switch that turns them on (the guards of findOwnedManualOfferActivation and applyActivationLinkage), and the Plan names no Part that removes it.',
  },
  {
    file: 'involve/conversion-ingest.service.ts',
    call: '@InjectModel(FeeRate.name)',
    ticket: '#6466',
    why: 'The service only hands the Fee Structure to the session forms of the cashback lock and applyPartnerReversal, which move in Part 11; their forms without a session and the purchase-terms stamp are behind ConversionIngestPort (Part 9).',
  },
  {
    file: 'involve/conversion-ingest.service.ts',
    call: '@InjectModel(WalletAdjustment.name)',
    ticket: '#6466',
    why: 'The compensation read is behind ConversionIngestPort (Part 7). The service keeps the optional model as the switch that turns it on (the guard of findOrderCompensation) and hands it to applyPartnerReversal in its session form, which moves in Part 11; the form without a session is behind the port (Part 9).',
  },
  {
    file: 'involve/conversion-ingest.service.ts',
    call: '@InjectModel(BrandTermsVersion.name)',
    ticket: '#6466',
    why: 'The service no longer reads or hands on the brand-terms history: the purchase-terms stamp reads it behind ConversionIngestPort (Part 9). The parameter keeps its place because two constructions by position pass the next one (flaggedProgrammes) after it: the recorded kit (involve/testing/conversion-ingest-recording.ts) and involve/conversion-ingest.cap-currency-hold.mongo.spec.ts.',
  },
  // #6465 Part 11, which lists the whole involve folder. The founder-locked
  // flagged-programme hold is #6398's; this Part does not edit it.
  {
    file: 'involve/flagged-programme-hold.service.ts',
    call: '@InjectModel(Offer.name)',
    ticket: '#6398',
    why: 'The flagged-programme hold reads the programme a conversion names on the Offer model itself (the cap-currency hold reads through AffiliateCataloguePort since #6398 Part 7a). The file is founder-locked and moves behind the layer in #6398.',
  },
  {
    file: 'involve/flagged-programme-hold.service.ts',
    call: '@InjectModel(BrandTermsVersion.name)',
    ticket: '#6398',
    why: 'The hold reads the brand terms history for the purchase-terms stamp, so it compares a purchase with the cap that will pay it. The file is founder-locked and moves behind the layer in #6398.',
  },
  {
    file: 'involve/involve.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: "The catalogue sync's one session bridge (sessionOf): inside a run, the cap-currency guard (settleCapCurrency) and the hide sweep (hideProgrammesMissingFromFeed), both #6398's, and the cashback answer's activity row (AdminActivityService.appendRequired) still take a MongoDB session, so their writes commit in the run. It goes when #6398 gives the two helpers a token and #6402 moves the admin activity module behind the layer.",
  },
  {
    file: 'involve/testing/involve-catalogue-switch.scenarios.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: "The catalogue switch scenarios keep each run's session, so they can check that the session bridge of involve.service.ts hands the run's own session to the sweep, the held-currency clear and the activity row. It goes with that bridge (#6398, #6402).",
  },
  // #6396 Part 6. One exception excuses one call, and create, update and
  // delete each pass the session to appendRequired.
  {
    file: 'flash-sale/flash-sale-admin.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6396',
    why: 'Creating a campaign writes its activity event with AdminActivityService.appendRequired, which still takes a MongoDB session, so the event commits in the campaign write. The admin activity module moves behind the layer in #6402 Part 3.',
  },
  {
    file: 'flash-sale/flash-sale-admin.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6396',
    why: 'Updating a campaign writes its activity event with AdminActivityService.appendRequired, which still takes a MongoDB session, so the event commits in the campaign write. The admin activity module moves behind the layer in #6402 Part 3.',
  },
  {
    file: 'flash-sale/flash-sale-admin.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6396',
    why: 'Deleting a campaign writes its activity event with AdminActivityService.appendRequired, which still takes a MongoDB session, so the event commits in the campaign write. The admin activity module moves behind the layer in #6402 Part 3.',
  },
  // #6402 Part 22b
  {
    file: 'admin/subscriptions/subscriptions.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: "A plan save writes its activity event with AdminActivityService.appendRequired, which still takes a MongoDB session, so the event commits in the plan save's transaction (appendPlanActivity). The admin activity module moves behind the layer in #6402 Part 3.",
  },
  // #6402 Part 21b
  {
    file: 'admin/membership/membership.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: "A tier create, edit or delete writes its activity event with AdminActivityService.appendRequired, which still takes a MongoDB session, so the event commits in the tier write's transaction (appendTierActivity). The admin activity module moves behind the layer in #6402 Part 3.",
  },
  // #6402 Part 33
  {
    file: 'admin/missing-orders/missing-orders.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: "A claim's hand-off or note writes its activity row with AdminActivityService.appendRequired, which still takes a MongoDB session, so the row commits in the transaction of the claim write (appendActivity). The admin activity module moves behind the layer in #6402 Part 3.",
  },
  // #6405 Part Q1a
  {
    file: 'admin/withdraw-fee-coupons/withdraw-fee-coupons.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: "A coupon create or edit writes its activity event with AdminActivityService.appendRequired, which still takes a MongoDB session, so the event commits in the coupon write's transaction (appendActivity). The admin activity module moves behind the layer in #6402 Part 3.",
  },
  // #6405 Part Q1b
  {
    file: 'admin/mycashback-claim/admin-mycashback-claim.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: "A verify writes its activity event with AdminActivityService.appendRequired, which still takes a MongoDB session, so the event commits in the link's transaction. The admin activity module moves behind the layer in #6402 Part 3.",
  },
  // #6405 Part 6b: the merge write keeps one sessionOf for each caller that
  // still takes a MongoDB session.
  {
    file: 'admin/member-merge/member-merge-write.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6405',
    why: "The record movers (MemberMergeMoveContext.session) still take a MongoDB session, so the moved rows commit in the merge's transaction. They move behind the layer in #6405 Part 5, PR C.",
  },
  {
    file: 'admin/member-merge/member-merge-write.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: "The merge writes its activity event with AdminActivityService.appendRequired, which still takes a MongoDB session, so the event commits in the merge's transaction. The admin activity module moves behind the layer in #6402 Part 3.",
  },
  // #6405 Part 15b
  {
    file: 'admin/rewards/reward-key-release.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: "A release writes its activity event with AdminActivityService.appendRequired, which still takes a MongoDB session, so the event commits in the release's transaction. The admin activity module moves behind the layer in #6402 Part 3.",
  },
  // #6402 Part 39: the admin/brand-grouping folder is listed; each service
  // keeps its one sessionOf for the callers that still take a session.
  {
    file: 'admin/brand-grouping/brand-grouping.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: "A grouping's Apply and Undo write their activity row with AdminActivityService.appendRequired and touch the media registry with touchAttachInSession, which both still take a MongoDB session, so they commit in the unit's transaction (sessionOf). The admin activity module moves behind the layer in #6402 Part 3.",
  },
  {
    file: 'admin/brand-grouping/brand-join.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: "A join and its Undo write their activity row with AdminActivityService.appendRequired, which still takes a MongoDB session, so the row commits in the unit's transaction (sessionOf). The admin activity module moves behind the layer in #6402 Part 3.",
  },
  // #6402 Part 30
  {
    file: 'admin/shop-links/shop-links-xtra-import.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: "An Xtra import's apply writes its activity event with AdminActivityService.appendRequired, which still takes a MongoDB session, so the event commits in the transaction of the import's writes (appendImportActivity). The admin activity module moves behind the layer in #6402 Part 3.",
  },
  // #6402 Part 31
  {
    file: 'admin/partner-lists/partner-lists.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: "Accepting a list writes its activity event with AdminActivityService.appendRequired, which still takes a MongoDB session, so the event commits in the accept's transaction (appendAcceptActivity). The admin activity module moves behind the layer in #6402 Part 3.",
  },
  // #6402 Part 32
  {
    file: 'admin/stuck-reservations/stuck-reservation-admin.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: "An adoption or a clear writes its activity event with AdminActivityService.appendRequired, which still takes a MongoDB session, so the event commits in the transaction of the reservation write (appendActivity). The admin activity module moves behind the layer in #6402 Part 3.",
  },
  // #6402 Part 14
  {
    file: 'admin/user-admin/user-admin-service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: "Changing one's own password writes its activity event with AdminActivityService.appendRequired, which still takes a MongoDB session, so the event commits in the transaction of the password write. The admin activity module moves behind the layer in #6402 Part 3.",
  },
  // #6402 Part 18
  {
    file: 'admin/roles/admin-role.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: "Creating, editing or deleting a custom role writes its activity event through the controller's recorder, AdminActivityService.appendRequired, which still takes a MongoDB session, so the event commits in the transaction of the catalog change (recordIn). The admin activity module moves behind the layer in #6402 Part 3.",
  },
  // #6402 Part 44: the root admin service. One exception per reference, each
  // naming the ticket that moves it: #6405 for the money half, #6402 for the
  // offer calls and the leftovers that the offer Parts did not remove.
  {
    file: 'admin/admin.service.ts',
    call: '@InjectModel(Withdraw.name)',
    ticket: '#6405',
    why: 'The withdrawal approval (updateRequestWithdraw) and the withdrawal list, search and summary (getWithdrawAll, getWithdrawSummary, buildWithdrawSearchClauses) read and write Withdraw. The money half of this service stays here until #6405 moves it behind the layer.',
  },
  {
    file: 'admin/admin.service.ts',
    call: '@InjectModel(WithdrawFeeCoupon.name)',
    ticket: '#6405',
    why: "The withdrawal approval hands the model to releaseWithdrawReservation, which gives a rejected or returned withdrawal's fee coupon back. The money half of this service stays here until #6405 moves it behind the layer.",
  },
  {
    file: 'admin/admin.service.ts',
    call: '@InjectModel(WithdrawFeeCouponRedemption.name)',
    ticket: '#6405',
    why: "The withdrawal approval hands the model to releaseWithdrawReservation, which releases the coupon's redemption row. The money half of this service stays here until #6405 moves it behind the layer.",
  },
  {
    file: 'admin/admin.service.ts',
    call: '@InjectModel(GoGoPassBenefitRedemption.name)',
    ticket: '#6405',
    why: 'The withdrawal approval hands the model to releaseWithdrawReservation, which gives the GoGoPass benefit slot back. The money half of this service stays here until #6405 moves it behind the layer.',
  },
  {
    file: 'admin/admin.service.ts',
    call: '@InjectModel(User.name)',
    ticket: '#6405',
    why: 'The withdrawal approval (payout user and merge refusal), the withdrawal search, the Involve conversion list and the manual conversion (addManualConversion) read User. The money half of this service stays here until #6405 moves it behind the layer.',
  },
  {
    file: 'admin/admin.service.ts',
    call: '@InjectModel(FeeRate.name)',
    ticket: '#6405',
    why: 'The fee rate and referral bonus reads and writes (getFeeRate, getReferralBonusPercent, updateFeeRate) and the conversion list and export read FeeRate. The money half of this service stays here until #6405 moves it behind the layer.',
  },
  {
    file: 'admin/admin.service.ts',
    call: '@InjectModel(Offer.name)',
    ticket: '#6405',
    why: 'The manual conversion (addManualConversion) reads Offer, which is the money half. saveTopBrands also hands the model to mirrorTopBrandExtraStoreFlags, an offer call that #6402 has not yet moved behind AdminTopBrandsPort (see the next-steps note of #6402 Part 44), so #6405 removes this reference only after that call has moved.',
  },
  {
    file: 'admin/admin.service.ts',
    call: '@InjectModel(Brand.name)',
    ticket: '#6402',
    why: 'No method reads brandModel any more: the offer Parts moved its last read. The parameter keeps its place because the constructor takes the next ports by position (AdminCategoryPort follows it). A later #6402 Part removes it with the constructor change.',
  },
  {
    file: 'admin/admin.service.ts',
    call: '@InjectModel(Conversion.name)',
    ticket: '#6405',
    why: 'The conversion list, summary, export, quarantine release, created-conversion reads and the manual conversion (addManualConversion) read and write Conversion. The money half of this service stays here until #6405 moves it behind the layer.',
  },
  {
    file: 'admin/admin.service.ts',
    call: '@InjectModel(TopBrandConfig.name)',
    ticket: '#6402',
    why: 'writeOfferUpdate and rejectOffer hand the model to syncOfferTopBrandMembership, which pulls a disabled or rejected offer out of the curated Top brands. Offer Parts 42 and 43 left this call. A later #6402 Part moves it onto AdminTopBrandsPort.',
  },
  {
    file: 'admin/admin.service.ts',
    call: '@InjectConnection()',
    ticket: '#6405',
    why: 'The withdrawal approval (updateRequestWithdraw) and the fee rate save (updateFeeRate) open their own transactions with connection.startSession. #6405 moves both onto TransactionPort.run with the rest of the money half.',
  },
  {
    file: 'admin/admin.service.ts',
    call: '@InjectModel(WithdrawMethod.name)',
    ticket: '#6405',
    why: 'The withdrawal approval flags a saved payout method when a transfer to it comes back (updateRequestWithdraw). The money half of this service stays here until #6405 moves it behind the layer.',
  },
  {
    file: 'admin/admin.service.ts',
    call: '@InjectModel(BrandTermsVersion.name)',
    ticket: '#6405',
    why: "The fee rate save (updateFeeRate) appends a brand_terms_versions row in the save's transaction when the fee or the global cap changes. The money half of this service stays here until #6405 moves it behind the layer.",
  },
  {
    file: 'admin/admin.service.ts',
    call: '@InjectModel(InvolveShop.name)',
    ticket: '#6402',
    why: "No method reads involveShopModel any more: the offer Parts moved the save warning's shop read. The parameter is optional and last of the models, and a spec that builds the service by position passes the next argument after it. A later #6402 Part removes it with the constructor change.",
  },
  {
    file: 'admin/admin.service.ts',
    call: 'created.save({session})',
    ticket: '#6405',
    why: 'updateFeeRate creates a fee rate row with created.save({ session }) inside its transaction. #6405 moves the fee rate save behind the layer with the rest of the money half.',
  },
  {
    file: 'admin/admin.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: "appendActivityInRun hands a run's token to AdminActivityService.appendRequired, which keeps accepting a MongoDB session (its callers do not change), so the activity row commits in the transaction of the withdrawal approval and of the offer saves. The bridge goes when no caller passes a session.",
  },
  {
    file: 'quest-task-engine/account-registration.service.ts',
    call: '@InjectConnection()',
    ticket: '#6403',
    why: 'Registration still opens its own session. TransactionPort.run would wrap a duplicate key as DuplicateKeyError and change the compensating path, which still reads error.code 11000, and the recordings.',
  },
  {
    file: 'quest-task-engine/account-registration.service.ts',
    call: '@InjectModel(User.name)',
    ticket: '#6403',
    why: 'The referral helpers in this service still take the User model and a ClientSession. User moves behind the layer in #6399. The registration reads and writes go through AccountRegistrationPort.',
  },
  {
    file: 'quest-task-engine/account-registration.service.ts',
    call: '11000',
    ticket: '#6403',
    why: 'The compensating path keeps a committed account on 11000 and rethrows every other store error. Wrapping 11000 as DuplicateKeyError would change that branch and the recordings.',
  },
  // #6403 Part 9b, remainder: the lifecycle service. Its reads and writes
  // go through ConversionLifecyclePort; the session and the duplicate reads
  // below stay until the hooks and the revision fence take a token.
  {
    file: 'quest-task-engine/conversion-lifecycle.service.ts',
    call: '@InjectConnection()',
    ticket: '#6403',
    why: "ingest still opens its own session: the callers' beforeWriteInTransaction and afterApplyInTransaction hooks and QuestRevisionFenceService.freezeMatchingInSession take that MongoDB session. TransactionPort.run would also wrap a duplicate key as DuplicateKeyError and change the retry paths below, which the PR A recordings (#7291) pin. The port's methods take the session's token (mongoTokenFor).",
  },
  {
    file: 'quest-task-engine/conversion-lifecycle.service.ts',
    call: '11000',
    ticket: '#6403',
    why: 'The local isDuplicateKeyError reads code 11000 for the four retry paths below; a DuplicateKeyError has no code and would never match them.',
  },
  {
    file: 'quest-task-engine/conversion-lifecycle.service.ts',
    call: 'isDuplicateKeyError(error)',
    ticket: '#6403',
    why: "The legacy first write: a rival's insert of the same row is read back as the winner (applyLegacyProjection). The port's legacy writes let the store's error escape unchanged, as on main.",
  },
  {
    file: 'quest-task-engine/conversion-lifecycle.service.ts',
    call: 'isDuplicateKeyError(error)',
    ticket: '#6403',
    why: "#6358 Part 2 A3: a duplicate from the caller's beforeWriteInTransaction hook is marked as the hook's, so the retry answers it as a repeat.",
  },
  {
    file: 'quest-task-engine/conversion-lifecycle.service.ts',
    call: 'isDuplicateKeyError(error)',
    ticket: '#6403',
    why: "#6358 Part 2 A3: the hook's duplicate retries once in a new transaction and is never read as a merchant-order claim.",
  },
  {
    file: 'quest-task-engine/conversion-lifecycle.service.ts',
    call: 'isDuplicateKeyError(error)',
    ticket: '#6403',
    why: 'An aborted ingest whose duplicate is the merchant-order claim reads the claim owner: another identity parks the notice as a conflict, the same identity retries once.',
  },
  // #6402 Part 17
  {
    file: 'admin/admin-invite.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: "A password reset writes its activity event with AdminActivityService.appendRequired, which still takes a MongoDB session, so the event commits in the reset's transaction (appendResetActivity). The admin activity module moves behind the layer in #6402 Part 3.",
  },
  {
    file: 'quest-task-engine/quest-task-state-inspector.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6403',
    why: 'The revision fence and the PointModule config mutation callback still accept the same native session. The callback must commit or roll back with the inspection, as in the PR A recordings.',
  },
  {
    file: 'quest-task-engine/quest-outbox-consumer.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6403',
    why: 'QuestTaskProgressService.applyOutboxInSession still writes the award through the native session. The award and the completion must commit or roll back together, as in the quest-outbox-consumer-p3 recordings.',
  },
  // #6403 Part 5
  {
    file: 'quest-provisional-score/quest-provisional-score.worker.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6403',
    why: "The drain applies the prepared score with QuestProvisionalScoreService.applyPreparedInSession, which still takes a MongoDB session (#6968's recorded step 51 writes through that session inside the transaction), so the score rows commit in the transaction of the job's completion. A later part of #6403 has the score service take the run's token.",
  },
  // #6403 Part 7: keep the operator context and the unported calls in place
  // while the evidence reads move.
  {
    file: 'quest-provisional-score/quest-provisional-score.operator-runtime.ts',
    call: '@InjectConnection()',
    ticket: '#6403',
    why: 'Candidate, reconciliation and journal calls still use the driver directly until their own slices move.',
  },
  {
    file: 'quest-provisional-score/quest-provisional-score.operator-runtime.ts',
    call: 'getConnectionToken()',
    ticket: '#6403',
    why: 'The operator CLI still opens and ends its own MongoDB sessions through the exported context.',
  },
  // #6463 Part 18
  {
    file: 'offer/offer.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: "The coupon create, edit and archive write their Platform activity event with AdminActivityService.appendRequired, which still takes a MongoDB session, so the event commits in the coupon write's run. The admin activity module moves behind the layer in #6402.",
  },
  // #6405 Part 20b, PR B: the cancel keeps one sessionOf for each caller
  // that still takes a MongoDB session.
  {
    file: 'withdraw/account-closure-payout-cancel.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6405',
    why: "releaseWithdrawReservation (admin/withdraw-reservation-release.ts) still takes a MongoDB session, so the GoGoPass slot and the fee coupon are given back in the reject's transaction. The helper moves behind the layer in #6405 Part 33d.",
  },
  {
    file: 'withdraw/account-closure-payout-cancel.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: "The reject writes its activity event with AdminActivityService.appendRequired, which still takes a MongoDB session, so the event commits in the reject's transaction. The admin activity module moves behind the layer in #6402 Part 3.",
  },
  // #6405 Part 19a
  {
    file: 'withdraw/quest-provisional-score-reconciliation.service.ts',
    call: '@InjectModel(Quest.name)',
    ticket: '#6405',
    why: "The lease's take, renewal, checkpoints and give-backs are behind QuestProvisionalScoreReconciliationPort (Part 19a). The pinned quest's eligibility read moves in Part 19b.",
  },
  {
    file: 'withdraw/quest-provisional-score-reconciliation.service.ts',
    call: '@InjectModel(Conversion.name)',
    ticket: '#6405',
    why: "The lease's take, renewal, checkpoints and give-backs are behind QuestProvisionalScoreReconciliationPort (Part 19a). The candidate conversion reads (the newest candidate and each batch) move in Part 19b.",
  },
  {
    file: 'withdraw/quest-provisional-score-reconciliation.service.ts',
    call: '@InjectModel(QuestProvisionalScoreLease.name)',
    ticket: '#6405',
    why: "The lease's take, renewal, checkpoints and give-backs are behind QuestProvisionalScoreReconciliationPort (Part 19a). The write fence (its in-session compare-and-set and its read) and the backoff write move in Part 19b.",
  },
]);

const NAMES = [
  'InjectModel',
  'InjectConnection',
  'getModelToken',
  'getConnectionToken',
  'mongoSessionOf',
  // #6557 Q2: the duplicate-key helpers of apps/api/src/data-access, for
  // adapters only, as the session is.
  'isMongoDuplicateKey',
  'duplicateIn',
  // #6557 Q2 review: the older `isDuplicateKeyError(err)` helpers
  // (ops-alert, user/unique-contact-fields,
  // involve/involve-tracking-liveness-errors) read 11000 for a service, and
  // never match a DuplicateKeyError, which has no code.
  'isDuplicateKeyError',
  // #6408: the Postgres transaction helpers. A postgres adapter may use
  // them. A mongo adapter, and any other non-test file, may not.
  'postgresClientOf',
  'isPostgresUniqueViolation',
  'postgresDuplicateIn',
];
const POSTGRES_NAMES = Object.freeze([
  'postgresClientOf',
  'isPostgresUniqueViolation',
  'postgresDuplicateIn',
]);

function isPostgresToken(token) {
  return POSTGRES_NAMES.some(
    (name) => token === name || token.startsWith(`${name}(`),
  );
}
/** MongoDB's duplicate-key codes (#6557 Q2): only an adapter reads them. */
const DUPLICATE_KEY_CODES = new Set([11000, 11001]);
const SOURCE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const ADAPTER = /\.mongo\.adapter\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const POSTGRES_ADAPTER = /\.postgres\.adapter\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const TEST_FILE = /\.(spec|test|e2e-spec)\.(ts|tsx|mts|cts|js|mjs|cjs)$/;

function listFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else if (entry.isFile() && SOURCE.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

/** A listed entry that names one source file, such as `admin/admin.service.ts`. */
function isListedFile(mod) {
  const name = mod.split('/').pop();
  return SOURCE.test(name) && !name.endsWith('.d.ts');
}

/** One listed entry is inside another (`admin` covers `admin/scope`). */
function covers(parent, child) {
  return child.startsWith(`${parent}/`);
}

function filesOf(full) {
  const stat = fs.statSync(full);
  if (stat.isDirectory()) return listFiles(full);
  if (stat.isFile() && SOURCE.test(full) && !full.endsWith('.d.ts')) return [full];
  return [];
}

function scriptKind(file) {
  if (file.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (/\.(js|mjs|cjs)$/.test(file)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

/**
 * Every reference to one of the refused names in a source file, as
 * { line, token, call }. A reference that is called (directly, or through
 * brackets, a comma, a cast, `!`, `satisfies`, `.bind(...)`, `.call(` or
 * `.apply(`) has the token `@InjectModel(` for a decorator or
 * `getModelToken(` for a plain call, and `call` is the call's text without
 * whitespace (what an exception names). Any other reference has the bare
 * name as its token (`mongoSessionOf`) and its own text as `call`.
 *
 * A reference is any use of a name other than its own import specifier: an
 * identifier bound to one of the names (the name itself, or a local name
 * from `import { InjectModel as IM }`), a member of that name
 * (`nm.InjectModel`, `nm['InjectModel']`, `nm[K]` where `K` is a variable
 * whose initializer is that string, `import x = nm.InjectModel`,
 * `const { InjectModel: x } = nm`), and a shorthand property or export.
 * Keys that declare something (`{ InjectModel: 1 }`, a class member, an
 * interface member, a JSX attribute) and a local declaration's own name are
 * not references.
 */
export function findCalls(file, source) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind(file));
  const isStringKey = (node) => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
  // Local names bound to one of the refused names: the names, and local
  // names from `import { InjectModel as IM }`. A key held by a variable, a
  // field, an enum member or any other holder needs no tracking: the string literal
  // that gives it its value is itself a finding (below).
  const bound = new Map(NAMES.map((n) => [n, n]));
  // Brackets, `as`, `<T>`, `satisfies` and `!` around a key do not change it.
  const bare = (node) => {
    let at = node;
    while (
      at &&
      (ts.isParenthesizedExpression(at) ||
        ts.isAsExpression(at) ||
        ts.isTypeAssertionExpression(at) ||
        ts.isSatisfiesExpression(at) ||
        ts.isNonNullExpression(at))
    ) {
      at = at.expression;
    }
    return at;
  };
  // The literal a key is written as, through brackets and casts:
  // `nm['InjectModel']`, `` nm[`InjectModel`] ``, `{ ['InjectModel']: x }`.
  const literalOf = (node) => {
    const at = bare(node);
    if (at && ts.isComputedPropertyName(at)) return literalOf(at.expression);
    return at && isStringKey(at) ? at : undefined;
  };
  // Lexical `const k = 'save'` holders (and shadowing `let`/`var`/parameters),
  // so `doc[k]()` is refused while bare `'save'` strings stay allowed.
  const scopeConsts = new Map();
  const setScopeConst = (scope, name, value) => {
    if (!scope) return;
    let map = scopeConsts.get(scope);
    if (!map) {
      map = new Map();
      scopeConsts.set(scope, map);
    }
    map.set(name, value);
  };
  const scopeOf = (node, isVar) => {
    let at = node.parent;
    while (at) {
      if (isVar) {
        if (ts.isFunctionLike(at) || ts.isClassStaticBlockDeclaration(at) || ts.isSourceFile(at) || ts.isModuleBlock(at)) return at;
      } else if (
        ts.isBlock(at) ||
        ts.isSourceFile(at) ||
        ts.isModuleBlock(at) ||
        ts.isCaseClause(at) ||
        ts.isDefaultClause(at) ||
        ts.isForStatement(at) ||
        ts.isForOfStatement(at) ||
        ts.isForInStatement(at)
      ) {
        return at;
      }
      at = at.parent;
    }
    return undefined;
  };
  const isSaveConst = (id) => {
    let at = id.parent;
    while (at) {
      const value = scopeConsts.get(at)?.get(id.text);
      if (value !== undefined) return value;
      at = at.parent;
    }
    return false;
  };
  const bindingScope = (node) => {
    let at = node.parent;
    while (
      at &&
      (ts.isObjectBindingPattern(at) || ts.isArrayBindingPattern(at) || ts.isBindingElement(at))
    ) {
      at = at.parent;
    }
    if (!at) return undefined;
    if (ts.isParameter(at)) return at.parent;
    if (ts.isVariableDeclaration(at)) {
      if (ts.isCatchClause(at.parent)) return at.parent;
      if (ts.isVariableDeclarationList(at.parent)) {
        const isVar = (at.parent.flags & (ts.NodeFlags.Const | ts.NodeFlags.Let)) === 0;
        return scopeOf(at.parent, isVar);
      }
    }
    return undefined;
  };
  const learn = (node) => {
    if (ts.isImportSpecifier(node)) {
      const imported = (node.propertyName ?? node.name).text;
      if (NAMES.includes(imported)) bound.set(node.name.text, imported);
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      if (ts.isCatchClause(node.parent)) {
        setScopeConst(node.parent, node.name.text, false);
      } else if (ts.isVariableDeclarationList(node.parent)) {
        const isConst = (node.parent.flags & ts.NodeFlags.Const) !== 0;
        const isVar = (node.parent.flags & (ts.NodeFlags.Const | ts.NodeFlags.Let)) === 0;
        const literal = isConst && node.initializer ? literalOf(node.initializer) : undefined;
        setScopeConst(scopeOf(node.parent, isVar), node.name.text, literal?.text === 'save');
      }
    } else if (ts.isParameter(node) && ts.isIdentifier(node.name)) {
      setScopeConst(node.parent, node.name.text, false);
    } else if (ts.isBindingElement(node) && ts.isIdentifier(node.name)) {
      setScopeConst(bindingScope(node), node.name.text, false);
    } else if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name) {
      setScopeConst(scopeOf(node, false), node.name.text, false);
    }
    ts.forEachChild(node, learn);
  };
  learn(sf);
  // Literals already reported as the key of a member read, so they are not
  // reported again as a bare string.
  const read = new Set();
  const refused = (text) => (text !== undefined && NAMES.includes(text) ? text : undefined);
  // A key written as one of the refused names, marked as read.
  const refusedKey = (node) => {
    const literal = literalOf(node);
    if (!literal || !NAMES.includes(literal.text)) return undefined;
    read.add(literal);
    return literal.text;
  };
  // Where a literal names something instead of being a value: a module path,
  // a literal type, or a key that declares a property, a class or interface
  // member or an enum member (also when computed, `{ ['InjectModel']: 1 }`).
  // The key of an assignment target is a read instead, handled with the
  // member reads.
  const declaresLiteral = (literal) => {
    let at = literal;
    while (
      at.parent &&
      (ts.isParenthesizedExpression(at.parent) ||
        ts.isAsExpression(at.parent) ||
        ts.isTypeAssertionExpression(at.parent) ||
        ts.isSatisfiesExpression(at.parent) ||
        ts.isNonNullExpression(at.parent))
    ) {
      at = at.parent;
    }
    const p = at.parent;
    if (!p) return false;
    if (
      ts.isImportDeclaration(p) ||
      ts.isExportDeclaration(p) ||
      ts.isExternalModuleReference(p) ||
      ts.isModuleDeclaration(p) ||
      // A literal type (`Pick<T, 'InjectModel'>`, `` `${'InjectModel'}` ``)
      // has no value at run time.
      ts.isLiteralTypeNode(p)
    ) {
      return true;
    }
    const key = ts.isComputedPropertyName(p) ? p : at;
    const member = key.parent;
    return (
      member.name === key &&
      (ts.isPropertyAssignment(member) ||
        ts.isPropertyDeclaration(member) ||
        ts.isMethodDeclaration(member) ||
        ts.isPropertySignature(member) ||
        ts.isMethodSignature(member) ||
        ts.isGetAccessorDeclaration(member) ||
        ts.isSetAccessorDeclaration(member) ||
        ts.isEnumMember(member))
    );
  };
  // An object literal written to, not read: the left of `=`, the head of a
  // for-of or for-in, or nested inside one (`({ InjectModel: f } = nm)`). Its
  // keys read the object on the right, so they are references.
  const isAssignmentTarget = (literal) => {
    let at = literal;
    for (;;) {
      const p = at.parent;
      if (!p) return false;
      if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken) return p.left === at;
      if (ts.isForOfStatement(p) || ts.isForInStatement(p)) return p.initializer === at;
      if (
        ts.isParenthesizedExpression(p) ||
        ts.isArrayLiteralExpression(p) ||
        ts.isSpreadElement(p) ||
        ts.isSpreadAssignment(p) ||
        (ts.isPropertyAssignment(p) && p.initializer === at)
      ) {
        at = ts.isPropertyAssignment(p) ? p.parent : p;
      } else {
        return false;
      }
    }
  };
  // Positions where an identifier names something instead of using it.
  const declares = (id) => {
    const p = id.parent;
    if (!p || p.name !== id) {
      return (
        ts.isImportSpecifier(p) ||
        ((ts.isLabeledStatement(p) || ts.isBreakStatement(p) || ts.isContinueStatement(p)) && p.label === id)
      );
    }
    return (
      ts.isPropertyAssignment(p) ||
      ts.isPropertyDeclaration(p) ||
      ts.isMethodDeclaration(p) ||
      ts.isPropertySignature(p) ||
      ts.isMethodSignature(p) ||
      ts.isGetAccessorDeclaration(p) ||
      ts.isSetAccessorDeclaration(p) ||
      ts.isEnumMember(p) ||
      ts.isJsxAttribute(p) ||
      ts.isVariableDeclaration(p) ||
      ts.isFunctionDeclaration(p) ||
      ts.isFunctionExpression(p) ||
      ts.isClassDeclaration(p) ||
      ts.isClassExpression(p) ||
      ts.isInterfaceDeclaration(p) ||
      ts.isTypeAliasDeclaration(p) ||
      ts.isEnumDeclaration(p) ||
      ts.isTypeParameterDeclaration(p) ||
      ts.isParameter(p) ||
      ts.isImportSpecifier(p) ||
      ts.isImportClause(p) ||
      ts.isNamespaceImport(p) ||
      ts.isImportEqualsDeclaration(p) ||
      // `{ other: x }` and `[x]` bind a local; `{ x }` also reads x (below).
      (ts.isBindingElement(p) && (p.propertyName !== undefined || !ts.isObjectBindingPattern(p.parent)))
    );
  };
  // The reference an identifier makes, as [name, expression], or undefined.
  const referenceOf = (id) => {
    const p = id.parent;
    if (ts.isPropertyAccessExpression(p) && p.name === id) return [refused(id.text), p];
    if (ts.isQualifiedName(p) && p.right === id) return [refused(id.text), p];
    if (ts.isBindingElement(p) && p.propertyName === id) return [refused(id.text), id];
    if (ts.isBindingElement(p) && !p.propertyName && p.name === id && ts.isObjectBindingPattern(p.parent)) {
      return [refused(id.text), id];
    }
    if (ts.isPropertyAssignment(p) && p.name === id && isAssignmentTarget(p.parent)) return [refused(id.text), id];
    if (declares(id)) return [undefined, id];
    return [bound.get(id.text), id];
  };
  // Climb what keeps a reference the same function: brackets, a comma's right
  // side, a cast, `!`, `satisfies`, `.bind(...)`.
  const climb = (node) => {
    let at = node;
    let bindCall;
    for (;;) {
      const p = at.parent;
      if (
        p &&
        (ts.isParenthesizedExpression(p) ||
          ts.isAsExpression(p) ||
          ts.isTypeAssertionExpression(p) ||
          ts.isNonNullExpression(p) ||
          ts.isSatisfiesExpression(p) ||
          (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.CommaToken && p.right === at))
      ) {
        at = p;
      } else if (
        p &&
        ts.isPropertyAccessExpression(p) &&
        p.expression === at &&
        p.name.text === 'bind' &&
        ts.isCallExpression(p.parent) &&
        p.parent.expression === p
      ) {
        at = p.parent;
        bindCall = p.parent;
      } else {
        return { top: at, bindCall };
      }
    }
  };
  const callOf = (expression) => {
    const { top, bindCall } = climb(expression);
    const p = top.parent;
    if (p && ts.isCallExpression(p) && p.expression === top) {
      return { top, call: p, args: p.arguments, bindCall };
    }
    if (
      p &&
      ts.isPropertyAccessExpression(p) &&
      p.expression === top &&
      (p.name.text === 'call' || p.name.text === 'apply') &&
      ts.isCallExpression(p.parent) &&
      p.parent.expression === p
    ) {
      return { top, call: p.parent, args: p.parent.arguments.slice(1), bindCall };
    }
    return { top, bindCall };
  };
  const text = (n) => n.getText(sf).replace(/\s+/g, '');
  const lineOf = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const calls = [];
  const report = (name, expression) => {
    const { top, call, args } = callOf(expression);
    if (!call) {
      calls.push({ line: lineOf(expression), token: name, call: text(top) });
      return;
    }
    const decorator = ts.isDecorator(call.parent);
    calls.push({
      line: lineOf(decorator ? call.parent : call),
      token: `${decorator ? '@' : ''}${name}(`,
      // What an exception names: no whitespace, no trailing comma.
      call: `${decorator ? '@' : ''}${text(call.expression)}(${args.map(text).join(',')})`,
    });
  };
  // #6557 Q1A: refuse `.save(` calls outside adapters; kept out of NAMES
  // so `'save'` as a string or `save()` as a bare call is allowed.
  const isSaveMember = (node) => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'save') return true;
    if (!ts.isElementAccessExpression(node)) return false;
    if (literalOf(node.argumentExpression)?.text === 'save') return true;
    const key = bare(node.argumentExpression);
    return Boolean(key && ts.isIdentifier(key) && isSaveConst(key));
  };
  const reportSave = (expression) => {
    const { call, args, bindCall } = callOf(expression);
    const actualCall = call ?? bindCall;
    if (!actualCall) return;
    const actualArgs = call ? args : bindCall.arguments;
    calls.push({
      line: lineOf(actualCall),
      token: '.save(',
      call: `${text(actualCall.expression)}(${actualArgs.map(text).join(',')})`,
    });
  };
  const visit = (node) => {
    if (ts.isIdentifier(node)) {
      const [name, expression] = referenceOf(node);
      if (name) report(name, expression);
    } else if (ts.isElementAccessExpression(node)) {
      const name = refusedKey(node.argumentExpression);
      if (name) report(name, node);
    } else if (ts.isBindingElement(node) && node.propertyName && !ts.isIdentifier(node.propertyName)) {
      // `const { 'InjectModel': x } = nm`, `const { ['InjectModel']: x } = nm`.
      const name = refusedKey(node.propertyName);
      if (name) report(name, node.propertyName);
    } else if (ts.isPropertyAssignment(node) && !ts.isIdentifier(node.name) && isAssignmentTarget(node.parent)) {
      // `({ 'InjectModel': x } = nm)`, `({ ['InjectModel']: x } = nm)`.
      const name = refusedKey(node.name);
      if (name) report(name, node.name);
    } else if (isStringKey(node) && NAMES.includes(node.text) && !read.has(node) && !declaresLiteral(node)) {
      // `const K = 'mongoSessionOf'`, `Reflect.get(nm, 'mongoSessionOf')`: a
      // value that names one of the refused names, whatever later holds or reads it.
      report(node.text, node);
    }
    if (isSaveMember(node)) reportSave(node);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return calls;
}

/**
 * Every numeric literal that is one of MongoDB's duplicate-key codes (11000,
 * 11001) in a source file, as { line, token, call } with the code as both
 * token and call (what an exception names) (#6557 Q2). Any spelling counts
 * (`11_000`, `0x2af8`, `1.1e4`), in a value or a type; a string, a bigint, a
 * comment and a code built at run time (`10999 + 1`) do not.
 */
export function findDuplicateKeyCodes(file, source) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind(file));
  const codes = [];
  const visit = (node) => {
    if (ts.isNumericLiteral(node) && DUPLICATE_KEY_CODES.has(Number(node.text))) {
      const code = String(Number(node.text));
      codes.push({ line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, token: code, call: code });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return codes;
}

/**
 * Test support: a file under a `testing/` folder of a module, such as an
 * in-memory stand-in for MongoDB that must raise MongoDB's own errors, or a
 * table that checks one against MongoDB's answers. It may use the
 * duplicate-key codes; the refused names are refused there as anywhere.
 */
function isTestSupport(rel) {
  return rel.split('/').slice(1, -1).includes('testing');
}

/** The first syntax error in a source file, as { line, message }, or null. */
export function parseError(file, source) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind(file));
  const [first] = sf.parseDiagnostics ?? [];
  if (!first) return null;
  return {
    line: sf.getLineAndCharacterOfPosition(first.start ?? 0).line + 1,
    message: ts.flattenDiagnosticMessageText(first.messageText, ' '),
  };
}

/**
 * Findings for the listed modules under `srcRoot`, as
 * { file, line, token } with `file` relative to `srcRoot`.
 */
export function findViolations({ srcRoot, modules, exceptions = [] }) {
  const findings = [];
  const used = new Set();
  const overlapped = new Set();
  const seenOverlap = new Set();
  for (const parent of modules) {
    const parentPath = path.join(srcRoot, parent);
    const parentIsFolder = fs.existsSync(parentPath) && fs.statSync(parentPath).isDirectory();
    for (const child of modules) {
      if (!covers(parent, child)) continue;
      const key = `${parent}\0${child}`;
      if (seenOverlap.has(key)) continue;
      seenOverlap.add(key);
      findings.push({
        file: parent,
        line: 0,
        token: `overlaps ${child}`,
        message: `lists ${parent} together with ${child}, and a folder entry already covers that nested entry`,
      });
      // The parent scan already reads the child. Skip the child only when
      // that scan will run, so a missing child is still a finding.
      if (parentIsFolder) overlapped.add(child);
    }
  }
  for (const mod of modules) {
    const full = path.join(srcRoot, mod);
    if (!fs.existsSync(full)) {
      findings.push({
        file: mod,
        line: 0,
        token: isListedFile(mod) ? 'missing module file' : 'missing module folder',
      });
      continue;
    }
    if (overlapped.has(mod)) continue;
    // Name order (code units), not the file system's: an exception's first
    // match must not depend on it.
    for (const file of filesOf(full).sort()) {
      const rel = path.relative(srcRoot, file).split(path.sep).join('/');
      if (TEST_FILE.test(rel)) continue;
      const source = fs.readFileSync(file, 'utf8');
      const broken = parseError(rel, source);
      if (broken) {
        findings.push({
          file: rel,
          line: broken.line,
          token: 'syntax error',
          message: `does not parse (${broken.message}), so a call could hide in it`,
        });
      }
      const references = findCalls(rel, source);
      // A mongo adapter may hold 11000. A postgres adapter may not.
      if (!isTestSupport(rel) && !ADAPTER.test(rel)) {
        references.push(...findDuplicateKeyCodes(rel, source));
      }
      for (const { line, token, call } of references) {
        // A mongo adapter keeps the Mongo helpers. A postgres adapter keeps
        // the Postgres helpers. Each is refused in the other, and in a service.
        if (ADAPTER.test(rel) && !isPostgresToken(token)) continue;
        if (POSTGRES_ADAPTER.test(rel) && isPostgresToken(token)) continue;
        // Each exception excuses exactly one call or code.
        const exception = exceptions.find((e) => !used.has(e) && e.file === rel && e.call === call);
        if (exception) used.add(exception);
        else findings.push({ file: rel, line, token });
      }
    }
  }
  for (const e of exceptions) {
    if (!used.has(e)) findings.push({ file: e.file, line: 0, token: `unused exception ${e.call}` });
  }
  return findings;
}

function main(argv) {
  let srcRoot = path.join(REPO_ROOT, 'apps/api/src');
  const modules = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--root') srcRoot = path.resolve(argv[++i]);
    else if (argv[i] === '--module') modules.push(argv[++i]);
  }
  const listed = modules.length > 0 ? modules : MODULES_BEHIND_THE_LAYER;
  const findings = findViolations({
    srcRoot,
    modules: listed,
    exceptions: modules.length > 0 ? [] : EXCEPTIONS,
  });
  for (const f of findings) {
    let line = isPostgresToken(f.token)
      ? `lint-model-injection: ${f.file}:${f.line} uses ${f.token} outside a .postgres.adapter.ts file`
      : `lint-model-injection: ${f.file}:${f.line} uses ${f.token} outside a .mongo.adapter.ts file`;
    if (f.message) line = `lint-model-injection: ${f.file}:${f.line} ${f.message}`;
    else if (DUPLICATE_KEY_CODES.has(Number(f.token))) {
      line = `lint-model-injection: ${f.file}:${f.line} uses the duplicate-key code ${f.token} outside a .mongo.adapter.ts file (an adapter reads it; a service catches DuplicateKeyError or reads a named result)`;
    }
    console.error(line);
  }
  if (findings.length === 0) {
    console.log(`lint-model-injection: ok (${listed.length} module(s) behind the layer)`);
  }
  return findings.length === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
