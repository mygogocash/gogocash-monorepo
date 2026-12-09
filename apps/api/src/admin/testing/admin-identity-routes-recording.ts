import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { getModelToken, MongooseModule } from '@nestjs/mongoose';
import * as bcrypt from 'bcrypt';
import { Types } from 'mongoose';

import {
  MongoRateLimitHitStore,
  RATE_LIMIT_HITS_COLLECTION,
} from 'src/auth/mongo-rate-limit.store';
import { setSharedRateLimitStore } from 'src/auth/rate-limit.store';
import { CountriesService } from 'src/countries/countries.service';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { EmailService } from 'src/email/email.service';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { InvolveService } from 'src/involve/involve.service';
import { StoredMediaService } from 'src/media/stored-media.service';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { PolicyMediaAssetRegistryService } from 'src/policy/policy-media-asset-registry.service';
import { PolicyMediaCleanupService } from 'src/policy/policy-media-cleanup.service';
import { PolicyMediaWriteService } from 'src/policy/policy-media-write.service';
import { ProgrammeRulesService } from 'src/programme-rules/programme-rules.service';
import type {
  EffectSource,
  RecordedRequest,
} from 'src/test-support/recorded-response';
import { UserService } from 'src/user/user.service';
import { JobService } from 'src/withdraw/cronjob/job.service';
import { ADMIN_ACTIVITY_PORT_PROVIDER } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../activity/schemas/admin-activity-event.schema';
import { AdminBannersPort } from '../admin-banners.port';
import { AdminCategoryPort } from '../admin-category.port';
import { AdminCuratedListsPort } from '../admin-curated-lists.port';
import { AdminDeepLinkListPort } from '../admin-deep-link-list.port';
import { ADMIN_INVITE_PORT_PROVIDER } from '../admin-invite.mongo.adapter';
import { AdminInviteService } from '../admin-invite.service';
import { AdminMyCashbackUsersPort } from '../admin-mycashback-users.port';
import { AdminOfferReviewPort } from '../admin-offer-review.port';
import { AdminOfferSavePort } from '../admin-offer-save.port';
import { AdminTopBrandsPort } from '../admin-top-brands.port';
import { AdminController } from '../admin.controller';
import { AdminService } from '../admin.service';
import type { Row } from '../brand-grouping/testing/recorded-effects';
import { ClosedBetaInviteService } from '../closed-beta-invite.service';
import { AdminMyCashbackClaimService } from '../mycashback-claim/admin-mycashback-claim.service';
import {
  AdminRoleRecord,
  AdminRoleRecordSchema,
} from '../roles/admin-role.schema';
import { AdminRoleService } from '../roles/admin-role.service';
import { ADMIN_ROLES_PORT_PROVIDER } from '../roles/admin-roles.mongo.adapter';
import {
  AdminInviteState,
  AdminInviteStateSchema,
} from '../schemas/admin-invite-state.schema';
import { AdminToken, AdminTokenSchema } from '../schemas/admin-token.schema';
import { AdminRegion, AdminRegionSchema } from '../scope/admin-region.schema';
import { AdminScopeService } from '../scope/admin-scope.service';
import { ADMIN_SCOPE_PORT_PROVIDER } from '../scope/admin-scope.mongo.adapter';
import { ADMIN_SESSION_PORT_PROVIDER } from '../session/admin-session.mongo.adapter';
import {
  ADMIN_ACCESS_TOKEN_TYPE,
  ADMIN_WEB_SESSION_CHANNEL,
  AdminSessionService,
} from '../session/admin-session.service';
import {
  AdminRefreshChain,
  AdminRefreshChainSchema,
} from '../session/schemas/admin-refresh-chain.schema';
import { ADMIN_ACCOUNTS_PORT_PROVIDER } from '../user-admin/admin-accounts.mongo.adapter';
import {
  ADMIN_LOGIN_FAILURES_COLLECTION,
  AdminLoginLockout,
} from '../user-admin/admin-login-lockout';
import { ADMIN_LOGIN_LOCKOUT_PORT_PROVIDER } from '../user-admin/admin-login-lockout.mongo.adapter';
import {
  UserAdmin,
  UserAdminSchema,
} from '../user-admin/schemas/user-admin.schema';
import { UserAdminService } from '../user-admin/user-admin-service';
import {
  asciiRecordingText,
  fixedId,
  sha256Hex,
  signedToken,
  stepClock,
  useIdentityApp,
  withInstalled,
  type Install,
  type StepOptions,
} from './admin-identity-recording';
import { ADMIN_GUARD_ACCOUNTS_PORT_PROVIDER } from 'src/admin/user-admin/admin-guard-accounts.mongo.adapter';

export const catalogRoleId = 'catalog_reader';
const rosterLock = 'admin_security_locks';
const models = [
  { name: UserAdmin.name, schema: UserAdminSchema },
  { name: AdminRoleRecord.name, schema: AdminRoleRecordSchema },
  { name: AdminRegion.name, schema: AdminRegionSchema },
  { name: AdminRefreshChain.name, schema: AdminRefreshChainSchema },
  { name: AdminInviteState.name, schema: AdminInviteStateSchema },
  { name: AdminToken.name, schema: AdminTokenSchema },
  { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
];

const fixtureEmails = [
  'root',
  'country-root',
  'region-root',
  'viewer',
  'other-market',
  'register',
  'invitee',
  'missing',
] as const;
type FixtureEmail = (typeof fixtureEmails)[number];
export const email = (name: FixtureEmail) =>
  [name, 'example.invalid'].join('@');
export const initialPassword = ['Assigned', 'Fixture', 'Initial', '13b'].join(
  '-',
);
export const newPassword = ['Assigned', 'Fixture', 'Updated', '13b'].join('-');
export const incorrectPassword = [
  'Assigned',
  'Fixture',
  'Incorrect',
  '13b',
].join('-');
export const inviteInput = ['part13b', 'invite', 'fixture'].join('-');
export const resetInput = ['part13b', 'reset', 'fixture'].join('-');

const originalHash = () => bcrypt.hashSync(initialPassword, 10);
let seededHash: string;

const markers = new Map<string, string>();
for (const name of fixtureEmails) {
  const address = email(name);
  markers.set(address, `<address ${name}>`);
  markers.set(address.toUpperCase(), `<uppercase address ${name}>`);
  markers.set(encodeURIComponent(address), `<url-encoded address ${name}>`);
}
for (const [value, label] of [
  [initialPassword, 'initial password'],
  [newPassword, 'new password'],
  [incorrectPassword, 'incorrect password'],
]) {
  markers.set(value, `<${label}>`);
}
for (const [value, label] of [
  [inviteInput, 'invite input'],
  [resetInput, 'reset input'],
]) {
  markers.set(value, `<${label}>`);
  markers.set(sha256Hex(value), `<sha256 of ${label}>`);
}

const markedHashes = new Map<string, string>();
function passwordMarker(hash: string): string {
  const seen = markedHashes.get(hash);
  if (seen) return seen;
  const initial = bcrypt.compareSync(initialPassword, hash);
  const updated = !initial && bcrypt.compareSync(newPassword, hash);
  if ((!initial && !updated) || bcrypt.getRounds(hash) !== 10) {
    throw new Error('The recording encountered an unexpected password hash.');
  }
  const label = `<bcrypt cost 10 of ${initial ? 'initial' : 'new'} password>`;
  markedHashes.set(hash, label);
  return label;
}

/** Keep stable, checked markers also inside each ordered Mongo wire string. */
function redact(text: string): string {
  let marked = text.replace(
    /\$2[abxy]\$\d{2}\$[./A-Za-z0-9]{53}/g,
    passwordMarker,
  );
  for (const [value, marker] of [...markers].sort(
    ([left], [right]) => right.length - left.length,
  )) {
    marked = marked.replaceAll(value, marker);
  }
  if (
    /eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.|[\w.+-]+(?:@|%40)example\.invalid|\b[0-9a-f]{64}\b/i.test(
      marked,
    )
  ) {
    throw new Error('The recording encountered an unmarked identity value.');
  }
  return marked;
}

function redactEffects(value: unknown): unknown {
  if (typeof value === 'string') return redact(value);
  if (Array.isArray(value)) return value.map(redactEffects);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, redactEffects(inner)]),
    );
  }
  return value;
}

const nodeCrypto =
  jest.requireActual<typeof import('node:crypto')>('node:crypto');
const actualRandomBytes = nodeCrypto.randomBytes;
const pinInviteDraws: Install = () => {
  let draws = 0;
  const spy = jest.spyOn(nodeCrypto, 'randomBytes').mockImplementation(((
    size: number,
    callback?: (err: Error | null, value: Buffer) => void,
  ) => {
    if (callback) return actualRandomBytes(size, callback);
    draws += 1;
    const bytes = Buffer.alloc(size, draws);
    const hex = bytes.toString('hex');
    markers.set(hex, `<invite draw ${draws} (${size} bytes)>`);
    markers.set(sha256Hex(hex), `<sha256 of invite draw ${draws}>`);
    return bytes;
  }) as typeof actualRandomBytes);
  return () => spy.mockRestore();
};

type SentEmail = Parameters<EmailService['sendEmail']>[0];
const sent: SentEmail[] = [];
const emailEffects: EffectSource = {
  begin: () => {
    sent.length = 0;
  },
  end: () =>
    sent
      .splice(0)
      .map((call) =>
        call.html === undefined
          ? call
          : { ...call, html: asciiRecordingText(call.html) },
      ),
};
const emailStandIn = {
  async sendEmail(call: SentEmail) {
    sent.push(call);
  },
};

/**
 * Only identity-related providers have live dependencies. A missing dependency
 * on the rest of AdminService fails closed if a route tries to use it.
 */
const unusedDependencies = [
  ...[
    'Withdraw',
    'WithdrawFeeCoupon',
    'WithdrawFeeCouponRedemption',
    'GoGoPassBenefitRedemption',
    'User',
    'FeeRate',
    'Offer',
    'Brand',
    'Conversion',
    'TopBrandConfig',
  ].map((name) => getModelToken(name)),
  AdminBannersPort,
  AdminCategoryPort,
  AdminCuratedListsPort,
  AdminDeepLinkListPort,
  AdminMyCashbackUsersPort,
  AdminOfferReviewPort,
  AdminOfferSavePort,
  AdminTopBrandsPort,
  CategoryIntegrityService,
  ClosedBetaInviteService,
  ConversionIngestService,
  CountriesService,
  AdminMyCashbackClaimService,
  InvolveService,
  JobService,
  PolicyMediaAssetRegistryService,
  PolicyMediaCleanupService,
  PolicyMediaWriteService,
  ProgrammeRulesService,
  StoredMediaService,
  UserService,
];

@Module({
  imports: [JwtModule.register({}), MongooseModule.forFeature(models)],
  controllers: [AdminController],
  providers: [
    AdminService,
    UserAdminService,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    AdminInviteService,
    AdminLoginLockout,
    AdminRoleService,
    AdminScopeService,
    ADMIN_SCOPE_PORT_PROVIDER,
    AdminSessionService,
    BrandedEmailRenderer,
    MongoRateLimitHitStore,
    ADMIN_ACCOUNTS_PORT_PROVIDER,
    // #6402 Part 15: the auth guard reads the stored identity through its port.
    ADMIN_GUARD_ACCOUNTS_PORT_PROVIDER,
    ADMIN_INVITE_PORT_PROVIDER,
    ADMIN_LOGIN_LOCKOUT_PORT_PROVIDER,
    ADMIN_SESSION_PORT_PROVIDER,
    // #6402 Part 18: the role catalog behind its port.
    ADMIN_ROLES_PORT_PROVIDER,
    TRANSACTION_PORT_PROVIDER,
    {
      provide: ConfigService,
      useValue: {
        get: (key: string) =>
          key === 'env.ADMIN_APP_URL'
            ? 'https://admin.example.invalid'
            : undefined,
      },
    },
    { provide: EmailService, useValue: emailStandIn },
    ...unusedDependencies.map((provide) => ({
      provide,
      useValue: Object.freeze({}),
    })),
  ],
})
class AdminIdentityRoutesModule {}

export const ids = {
  root: fixedId(134, 1),
  countryRoot: fixedId(134, 2),
  viewer: fixedId(134, 3),
  otherMarket: fixedId(134, 4),
  regionRoot: fixedId(134, 5),
  absent: fixedId(134, 99),
};

const hq = { kind: 'hq' };
export const thailand = { kind: 'country', countryCodes: ['TH'] };
const vietnam = { kind: 'country', countryCodes: ['VN'] };
const sea = { kind: 'region', regionIds: ['sea'] };

const adminRows = (): Row[] =>
  [
    {
      _id: ids.root,
      username: 'Root',
      email: email('root'),
      role: 'superadmin',
      scope: hq,
    },
    {
      _id: ids.countryRoot,
      username: 'Thailand Root',
      email: email('country-root'),
      role: 'superadmin',
      scope: thailand,
    },
    {
      _id: ids.viewer,
      username: 'Thailand Viewer',
      email: email('viewer'),
      role: 'viewer',
      scope: thailand,
    },
    {
      _id: ids.otherMarket,
      username: 'Vietnam Viewer',
      email: email('other-market'),
      role: catalogRoleId,
      scope: vietnam,
    },
    {
      _id: ids.regionRoot,
      username: 'Region Root',
      email: email('region-root'),
      role: 'superadmin',
      scope: sea,
    },
  ].map((row) => ({ ...row, password: seededHash, session_version: 0 }));

const roleRows = (): Row[] => [
  {
    _id: fixedId(134, 11),
    roleId: 'z-editor',
    label: 'Z Editor',
    system: false,
    permissions: ['dashboard:view'],
  },
  {
    _id: fixedId(134, 12),
    roleId: catalogRoleId,
    label: 'Catalog Reader',
    system: false,
    permissions: ['dashboard:view'],
  },
  {
    _id: fixedId(134, 13),
    roleId: 'retired-editor',
    label: 'Retired Editor',
    system: false,
    description: 'Legacy role',
    permissions: ['dashboard:view'],
  },
  {
    _id: fixedId(134, 14),
    roleId: 'viewer',
    label: 'Viewer',
    system: true,
    permissions: ['dashboard:view'],
  },
];

export function inviteRow(expiresAt: Date): Row {
  return {
    _id: fixedId(134, 31),
    purpose: 'invite',
    tokenHash: sha256Hex(inviteInput),
    email: email('invitee'),
    role: 'viewer',
    scope: thailand,
    expiresAt,
    usedAt: null,
  };
}

export function resetRow(expiresAt: Date): Row {
  return {
    _id: fixedId(134, 32),
    purpose: 'reset',
    tokenHash: sha256Hex(resetInput),
    email: email('viewer'),
    adminId: ids.viewer,
    sessionVersion: 0,
    expiresAt,
    usedAt: null,
  };
}

function markLoginStreaks(): void {
  for (const name of fixtureEmails) {
    const account = sha256Hex(email(name));
    for (const localClient of ['127.0.0.1', '::ffff:127.0.0.1', 'unknown']) {
      const client = sha256Hex(localClient).slice(0, 32);
      markers.set(`${account}:${client}`, `<client streak of ${name}>`);
    }
    markers.set(account, `<account streak of ${name}>`);
  }
}

export function useAdminIdentityRoutes(recordingFolder: string, uri: string) {
  const app = useIdentityApp(recordingFolder, uri, {
    module: AdminIdentityRoutesModule,
    guards: [],
    caller: {},
    recorded: (collectionOf) => [
      ...models.map(({ name }) => collectionOf(name)),
      ADMIN_LOGIN_FAILURES_COLLECTION,
      RATE_LIMIT_HITS_COLLECTION,
      rosterLock,
    ],
    upserted: (collectionOf) => [collectionOf(AdminInviteState.name)],
    seeds: (collectionOf) => ({
      [collectionOf(UserAdmin.name)]: adminRows(),
      [collectionOf(AdminRoleRecord.name)]: roleRows(),
      [collectionOf(AdminRegion.name)]: [
        {
          _id: fixedId(134, 21),
          slug: 'z-region',
          label: 'Z Region',
          countryCodes: ['VN'],
        },
        {
          _id: fixedId(134, 22),
          slug: 'sea',
          label: 'South East Asia',
          countryCodes: ['TH', 'VN'],
        },
      ],
      [rosterLock]: [{ _id: 'superadmin-roster', sequence: 1 }],
    }),
    effects: { email: emailEffects },
    transform: redactEffects,
    redactHttp: redact,
  });

  beforeAll(async () => {
    seededHash = originalHash();
    markLoginStreaks();
    // The production module leaves tests on an in-memory budget by default.
    // Use its Mongo store so requests capture the guard's writes and ordering.
    const rateLimits = app.app().get(MongoRateLimitHitStore);
    await rateLimits.ensureIndexes();
    setSharedRateLimitStore(rateLimits);
  });
  afterAll(() => setSharedRateLimitStore(undefined));

  const failAudit: Install = () => {
    const activity = app.app().get(AdminActivityService);
    const append = activity.appendRequired.bind(activity);
    const spy = jest
      .spyOn(activity, 'appendRequired')
      .mockImplementation(async (...args) => {
        await append(...args);
        throw new Error('Synthetic failure after the audit insert');
      });
    return () => spy.mockRestore();
  };

  function route(
    name: string,
    method: RecordedRequest['method'],
    path: string,
    options: StepOptions & {
      body?: unknown;
      actor?: Types.ObjectId;
      generation?: number;
      failAfterAudit?: boolean;
    } = {},
  ) {
    const { body, actor, generation, failAfterAudit, ...step } = options;
    app.step(
      name,
      () => ({
        method,
        path: `/admin${path}`,
        ...(body === undefined ? {} : { body }),
        ...(actor === undefined
          ? {}
          : {
              headers: {
                authorization: `Bearer ${signedToken({
                  sub: actor.toHexString(),
                  typ: ADMIN_ACCESS_TOKEN_TYPE,
                  session_channel: ADMIN_WEB_SESSION_CHANNEL,
                  session_version: generation ?? 0,
                })}`,
              },
            }),
      }),
      {
        ...step,
        env: {
          ADMIN_FORWARDER_SECRET: undefined,
          CF_EDGE_SECRET: undefined,
          RAILWAY_ENVIRONMENT: undefined,
          RAILWAY_SERVICE_NAME: undefined,
          RAILWAY_PROJECT_ID: undefined,
          ...step.env,
        },
        around: async (go) => {
          const run = withInstalled(
            pinInviteDraws,
            ...(failAfterAudit ? [failAudit] : []),
          );
          await run(() => (step.around ? step.around(go) : go()));
        },
      },
    );
  }

  const tokenWorld =
    (row: Row) => (collectionOf: (name: string) => string) => ({
      [collectionOf(AdminToken.name)]: [row],
    });

  const tomorrow = (step: string) =>
    new Date(stepClock(step).getTime() + 86_400_000);

  return { ...app, route, tokenWorld, tomorrow };
}
