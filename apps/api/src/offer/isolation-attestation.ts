import { ServiceUnavailableException } from '@nestjs/common';

import {
  resolveDeployEnvironment,
  resolveDeployRevision,
} from '../common/platform-identity';

export const PREVIEW_ISOLATION_ATTESTATION_SCHEMA =
  'gogocash.preview-isolation-attestation.v1' as const;

const FULL_GIT_REVISION = /^[0-9a-f]{40}$/;

/** Known-production Firebase project ID. */
const PRODUCTION_FIREBASE_PROJECT_ID = 'gogocash-7518f';
/** Known non-production Firebase project IDs. */
const NON_PRODUCTION_FIREBASE_PROJECT_IDS = new Set([
  'gogocash-staging',
  'gogocash-staging-637d5',
]);
/** Known-production R2 bucket name. */
const PRODUCTION_R2_BUCKET = 'gogocash-catalog-production';
/** Known-staging R2 bucket name. */
const STAGING_R2_BUCKET = 'gogocash-catalog-staging';
/** Production R2 public hostname (without scheme). */
const PRODUCTION_R2_HOST_FRAGMENT = 'media.gogocash.co';
/** Staging R2 public hostname fragment. */
const STAGING_R2_HOST_FRAGMENT = 'media-staging';

export type MongoHostClass =
  'preview' | 'staging' | 'local' | 'non-staging' | 'absent';
export type MongoDbClass = 'staging' | 'qa' | 'dev' | 'other' | 'absent';
export type R2BucketClass = 'staging' | 'production' | 'custom' | 'absent';
export type R2HostClass = 'staging' | 'production' | 'custom' | 'absent';
export type FirebaseClass = 'staging' | 'production' | 'other' | 'absent';
export type StripeClass = 'test' | 'live' | 'other' | 'absent';
export type ProviderPresence = 'present' | 'absent';
export type IsolationGateStatus = 'isolated' | 'breached';

export interface PreviewIsolationAttestation {
  schema: typeof PREVIEW_ISOLATION_ATTESTATION_SCHEMA;
  environment: 'preview';
  revision: string;
  mongo: {
    host_class: MongoHostClass;
    db_class: MongoDbClass;
  };
  queue: {
    analytics_outbox_enabled: boolean;
  };
  cron: {
    enabled: boolean;
  };
  r2: {
    bucket_class: R2BucketClass;
    host_class: R2HostClass;
  };
  providers: {
    involve: ProviderPresence;
    optimise: ProviderPresence;
    accesstrade: ProviderPresence;
    firebase: FirebaseClass;
    stripe: StripeClass;
    email: ProviderPresence;
    analytics: ProviderPresence;
  };
  chain: {
    polygon_present: boolean;
    bnb_present: boolean;
    sonic_present: boolean;
    celo_present: boolean;
  };
  payout: {
    withdrawals_on: boolean;
  };
  feature_flags: {
    minipay_enabled: boolean;
    gogotrack_enabled: boolean;
    referral_bonus_enabled: boolean;
    person_profile_sync_enabled: boolean;
  };
  isolation_gate: {
    status: IsolationGateStatus;
    blocking_fields: string[];
  };
}

/** Classify the MongoDB host without emitting its value. */
export function classifyMongoHost(uri: string | undefined): MongoHostClass {
  if (!uri?.trim()) return 'absent';
  // Strip scheme
  const withoutScheme = uri.replace(/^mongodb(\+srv)?:\/\//, '');
  // Strip credentials (user:pass@host/db → host/db)
  const atIndex = withoutScheme.lastIndexOf('@');
  const afterAuth =
    atIndex !== -1 ? withoutScheme.slice(atIndex + 1) : withoutScheme;
  // Primary host is before the first slash, port suffix, or comma (replica-set)
  const host = afterAuth
    .split('/')[0]
    .split(',')[0]
    .split(':')[0]
    .toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') {
    return 'local';
  }
  // Preview Railway/Atlas hosts use "preview" rather than "staging".
  if (host.includes('preview')) return 'preview';
  if (host.includes('staging')) return 'staging';
  return 'non-staging';
}

/** Classify the MongoDB database name without emitting its value. */
export function classifyMongoDb(uri: string | undefined): MongoDbClass {
  if (!uri?.trim()) return 'absent';
  // db name is the path segment after the last slash, before any query string
  const match = uri.match(/\/([^/?#]+)(?:[?#]|$)/);
  const db = (match?.[1] ?? '').toLowerCase();
  if (!db) return 'absent';
  if (db.includes('staging')) return 'staging';
  if (db.includes('qa')) return 'qa';
  if (db.includes('dev')) return 'dev';
  return 'other';
}

/** Classify the R2 bucket name without emitting its value. */
export function classifyR2Bucket(bucket: string | undefined): R2BucketClass {
  if (!bucket?.trim()) return 'absent';
  const b = bucket.trim();
  if (b === STAGING_R2_BUCKET) return 'staging';
  if (b === PRODUCTION_R2_BUCKET) return 'production';
  return 'custom';
}

/** Classify the R2 public base URL without emitting its value. */
export function classifyR2Host(publicBaseUrl: string | undefined): R2HostClass {
  if (!publicBaseUrl?.trim()) return 'absent';
  const url = publicBaseUrl.trim().toLowerCase();
  if (url.includes(STAGING_R2_HOST_FRAGMENT)) return 'staging';
  if (url.includes(PRODUCTION_R2_HOST_FRAGMENT)) return 'production';
  return 'custom';
}

/** Classify the Firebase project ID without emitting its value. */
export function classifyFirebase(projectId: string | undefined): FirebaseClass {
  if (!projectId?.trim()) return 'absent';
  const id = projectId.trim();
  if (id === PRODUCTION_FIREBASE_PROJECT_ID) return 'production';
  if (NON_PRODUCTION_FIREBASE_PROJECT_IDS.has(id)) return 'staging';
  return 'other';
}

/** Classify the Stripe secret key without emitting its value. */
export function classifyStripe(secretKey: string | undefined): StripeClass {
  if (!secretKey?.trim()) return 'absent';
  const key = secretKey.trim();
  if (key.startsWith('sk_live_')) return 'live';
  if (key.startsWith('sk_test_')) return 'test';
  return 'other';
}

function buildAttestation(
  env: NodeJS.ProcessEnv,
  revision: string,
): PreviewIsolationAttestation {
  const mongoHostClass = classifyMongoHost(env.MONGO_URI);
  const mongoDbClass = classifyMongoDb(env.MONGO_URI);
  const r2BucketClass = classifyR2Bucket(env.R2_BUCKET);
  const r2HostClass = classifyR2Host(env.R2_PUBLIC_BASE_URL);
  const firebaseClass = classifyFirebase(env.FIREBASE_PROJECT_ID);
  const stripeClass = classifyStripe(env.STRIPE_SECRET_KEY);

  // Isolation gate: collect every confirmed production marker
  const blocking: string[] = [];
  if (firebaseClass === 'production') blocking.push('providers.firebase');
  if (stripeClass === 'live') blocking.push('providers.stripe');
  if (r2BucketClass === 'production') blocking.push('r2.bucket');
  if (r2HostClass === 'production') blocking.push('r2.host');
  if (mongoHostClass === 'non-staging') blocking.push('mongo.host');

  // GoGoTrack: canonical GOGOTRACK_ENABLED wins over legacy GOTOTRACK_ENABLED alias
  const gogotrackEnabled =
    env.GOGOTRACK_ENABLED !== undefined
      ? env.GOGOTRACK_ENABLED !== 'false'
      : env.GOTOTRACK_ENABLED !== 'false';

  const chainPresent = (raw: string | undefined): boolean =>
    Boolean(raw?.trim() && Number.isFinite(Number(raw.trim())));

  return {
    schema: PREVIEW_ISOLATION_ATTESTATION_SCHEMA,
    environment: 'preview',
    revision,
    mongo: {
      host_class: mongoHostClass,
      db_class: mongoDbClass,
    },
    queue: {
      analytics_outbox_enabled: env.ANALYTICS_OUTBOX_ENABLED === 'true',
    },
    cron: {
      // Only the literal string 'false' disables (mirrors legacy-cron-gate.ts)
      enabled: env.CRON_ENABLED !== 'false',
    },
    r2: {
      bucket_class: r2BucketClass,
      host_class: r2HostClass,
    },
    providers: {
      // #1707 — INVOLVE_SECRET_OLD used to count as presence here. Its only
      // consumer (the legacy conversion cron) was dead code and has been
      // removed, so a stack carrying only that variable configures nothing.
      involve: env.INVOLVE_SECRET?.trim() ? 'present' : 'absent',
      optimise: env.OPTIMISE_API_KEY?.trim() ? 'present' : 'absent',
      accesstrade: env.ACCESSTRADE_POSTBACK_SECRET?.trim()
        ? 'present'
        : 'absent',
      firebase: firebaseClass,
      stripe: stripeClass,
      email: env.RESEND_API_KEY?.trim() ? 'present' : 'absent',
      analytics: env.POSTHOG_KEY?.trim() ? 'present' : 'absent',
    },
    chain: {
      polygon_present: chainPresent(env.CHAIN_ID_WITHDRAW_POLYGON),
      bnb_present: chainPresent(env.CHAIN_ID_WITHDRAW_BNB),
      sonic_present: chainPresent(env.CHAIN_ID_WITHDRAW_SONIC),
      celo_present: chainPresent(env.CHAIN_ID_WITHDRAW_CELO),
    },
    payout: {
      // Only the literal string 'false' pauses (mirrors withdraw-gate.ts)
      withdrawals_on: env.WITHDRAWALS_ENABLED !== 'false',
    },
    feature_flags: {
      // OPT-IN flags: only literal 'true' enables
      minipay_enabled: env.MINIPAY_ENABLED === 'true',
      gogotrack_enabled: gogotrackEnabled,
      referral_bonus_enabled:
        env.REFERRAL_BONUS_ENABLED?.trim().toLowerCase() === 'true',
      person_profile_sync_enabled:
        env.PERSON_PROFILE_SYNC_ENABLED?.trim().toLowerCase() === 'true',
    },
    isolation_gate: {
      status: blocking.length === 0 ? 'isolated' : 'breached',
      blocking_fields: blocking,
    },
  };
}

/**
 * Resolve the preview isolation attestation for the current deployment.
 *
 * Only available when the platform states a `preview` environment name and a
 * full 40-character commit SHA: Railway's injected pair, or DEPLOY_ENV and
 * DEPLOY_REVISION off Railway (common/platform-identity.ts; a pair that
 * disagrees with Railway's states nothing). All other environments (including
 * production, staging, and dev) throw a 503 so the route cannot be scraped for
 * environment configuration outside of preview builds.
 */
export function resolveIsolationAttestation(
  env: NodeJS.ProcessEnv = process.env,
): PreviewIsolationAttestation {
  const envName = resolveDeployEnvironment(env).value?.trim();
  const revision = resolveDeployRevision(env).value?.trim().toLowerCase();
  if (envName !== 'preview' || !revision || !FULL_GIT_REVISION.test(revision)) {
    throw new ServiceUnavailableException(
      'Preview isolation attestation is unavailable',
    );
  }
  return buildAttestation(env, revision);
}
