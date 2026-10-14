/**
 * Platform-neutral process identity (migration program P1 step 3; step 2's
 * scheduler owner names and the boot check's process role live here too).
 *
 * Railway injects RAILWAY_ENVIRONMENT_NAME and RAILWAY_GIT_COMMIT_SHA into
 * every deployment, and a dozen readers decide behaviour on them: the
 * deployment proof, the isolation attestation, the QA guards, RevenueCat's
 * production check, the analytics consent gate and the Solana environment
 * attestation. Off Railway those names are absent, so each reader would take
 * a non-Railway host for a laptop (or, through NODE_ENV, for production).
 * DEPLOY_ENV and DEPLOY_REVISION are the names any host sets instead. This
 * module is the one place that resolves each pair; readers never decide on
 * either name directly.
 *
 * The contract, for both pairs:
 * - A name counts as set when its trimmed value is non-empty.
 * - Only the Railway name set, or neither: the raw Railway value, untouched.
 *   Every reader keeps its own normalization (trim, lowercase or exact
 *   match), so a host that sets no DEPLOY_* name reads byte for byte what it
 *   read before this module existed.
 * - Only the DEPLOY_* name set: its raw value, read exactly as the Railway
 *   name would have been.
 * - Both set, equal once trimmed: the raw Railway value (source `both`).
 * - Both set and different (a case-only difference included): a conflict.
 *   The value is undefined so every reader that needs a value fails closed
 *   (the attestations and QA guards it feeds open only off production), and
 *   readers that ask "is this production?" treat a conflict as production.
 *   Neither name wins: a copied DEPLOY_ENV must not relabel a Railway
 *   production service, and a copied RAILWAY_* name must not relabel a host
 *   that states its own identity.
 * - A conflict never stops a process from booting: the shared boot preflight
 *   logs one warning naming the variables (describeDeployIdentityConflicts),
 *   so a stray DEPLOY_* name cannot take a Railway service down.
 * - Metadata labels (deployEnvironmentLabel, deployRevisionLabel) are the one
 *   exception: they gate nothing, so they never fail closed. The Railway name
 *   when set, else the DEPLOY_* name, else the raw Railway value. A conflict
 *   keeps Railway's value.
 *
 * Generic metadata (APP_ENV, NODE_ENV, COMMIT_SHA, GIT_COMMIT_SHA,
 * GITHUB_SHA, RAILWAY_ENVIRONMENT) is never read here: those names are
 * copied between runtimes too easily to attest anything.
 */
type Env = Readonly<Record<string, string | undefined>>;

export type IdentitySource =
  'deploy' | 'railway' | 'both' | 'unset' | 'conflict';

export interface ResolvedIdentity {
  /** The raw value of the deciding name; undefined when unset or conflicting. */
  readonly value: string | undefined;
  readonly source: IdentitySource;
}

function isSet(raw: string | undefined): raw is string {
  return raw !== undefined && raw.trim() !== '';
}

function dualRead(
  platformNeutral: string | undefined,
  railway: string | undefined,
): ResolvedIdentity {
  if (!isSet(platformNeutral)) {
    return { value: railway, source: isSet(railway) ? 'railway' : 'unset' };
  }
  if (!isSet(railway)) return { value: platformNeutral, source: 'deploy' };
  return platformNeutral.trim() === railway.trim()
    ? { value: railway, source: 'both' }
    : { value: undefined, source: 'conflict' };
}

/** DEPLOY_ENV, else RAILWAY_ENVIRONMENT_NAME (see the module contract). */
export function resolveDeployEnvironment(
  env: Env = process.env,
): ResolvedIdentity {
  return dualRead(env.DEPLOY_ENV, env.RAILWAY_ENVIRONMENT_NAME);
}

/** DEPLOY_REVISION, else RAILWAY_GIT_COMMIT_SHA (see the module contract). */
export function resolveDeployRevision(
  env: Env = process.env,
): ResolvedIdentity {
  return dualRead(env.DEPLOY_REVISION, env.RAILWAY_GIT_COMMIT_SHA);
}

/**
 * Metadata labels (log, trace and analytics-event labels) read the same pair of
 * names as the resolvers above under a different rule, because a label gates
 * nothing. The Railway name wins when set, so a Railway service keeps its
 * labels byte for byte even with a stray DEPLOY_* name copied onto it. Only
 * when the Railway name is absent or blank does the DEPLOY_* name label the
 * telemetry, which is what stops a non-Railway host being labelled from
 * NODE_ENV. A conflict keeps Railway's value and never blanks a label; the
 * shared boot preflight already warns about it. With neither name set, the raw
 * Railway value passes through (blank included), so each caller's own fallback
 * chain (NODE_ENV, npm_package_version) runs exactly as before.
 */
function labelRead(
  railway: string | undefined,
  platformNeutral: string | undefined,
): string | undefined {
  if (isSet(railway)) return railway;
  if (isSet(platformNeutral)) return platformNeutral;
  return railway;
}

/** RAILWAY_ENVIRONMENT_NAME, else DEPLOY_ENV, for telemetry labels only. */
export function deployEnvironmentLabel(
  env: Env = process.env,
): string | undefined {
  return labelRead(env.RAILWAY_ENVIRONMENT_NAME, env.DEPLOY_ENV);
}

/** RAILWAY_GIT_COMMIT_SHA, else DEPLOY_REVISION, for telemetry labels only. */
export function deployRevisionLabel(
  env: Env = process.env,
): string | undefined {
  return labelRead(env.RAILWAY_GIT_COMMIT_SHA, env.DEPLOY_REVISION);
}

/**
 * The boot warning for both entry points when a DEPLOY_* name disagrees with
 * the Railway name it stands in for, or null when nothing disagrees (always,
 * while no DEPLOY_* name is set). A warning, never a refusal: the identity
 * readers already fail closed one by one, and a mismatch must not take a
 * Railway service down. One line that names the variables, never their
 * values.
 */
export function describeDeployIdentityConflicts(
  env: Env = process.env,
): string | null {
  const conflicts: string[] = [];
  if (resolveDeployEnvironment(env).source === 'conflict') {
    conflicts.push('DEPLOY_ENV disagrees with RAILWAY_ENVIRONMENT_NAME');
  }
  if (resolveDeployRevision(env).source === 'conflict') {
    conflicts.push('DEPLOY_REVISION disagrees with RAILWAY_GIT_COMMIT_SHA');
  }
  return conflicts.length > 0
    ? `platform-identity conflict: ${conflicts.join('; ')}; identity readers fail closed. Set one name, or both to the same value.`
    : null;
}

/**
 * The legacy-cron owner name (migration program P1 step 2). The scheduler
 * heartbeat is one document per owner name, which is how the watchdog tells a
 * second live owner from a restart. SCHEDULER_OWNER_NAME is the name any host
 * sets; RAILWAY_SERVICE_NAME, which Railway injects per service, stays the
 * fallback and is read exactly as before (trimmed, never validated).
 *
 * SCHEDULER_OWNER_NAME must be a 1-128 character [A-Za-z0-9._-] token: it
 * becomes a document id and is printed in ops alert emails. An invalid value
 * resolves to no name at all, never to the Railway fallback, so the owner
 * stops beating and the watchdog reports it instead of quietly merging two
 * owners into one document.
 */
export type SchedulerOwnerSource =
  'owner_name' | 'railway' | 'invalid' | 'unset';

const SCHEDULER_OWNER_NAME_TOKEN = /^[A-Za-z0-9._-]{1,128}$/;

export function resolveSchedulerOwnerName(env: Env = process.env): {
  readonly name: string;
  readonly source: SchedulerOwnerSource;
} {
  if (isSet(env.SCHEDULER_OWNER_NAME)) {
    const name = env.SCHEDULER_OWNER_NAME.trim();
    return SCHEDULER_OWNER_NAME_TOKEN.test(name)
      ? { name, source: 'owner_name' }
      : { name: '', source: 'invalid' };
  }
  const railway = env.RAILWAY_SERVICE_NAME?.trim() || '';
  return railway
    ? { name: railway, source: 'railway' }
    : { name: '', source: 'unset' };
}

/**
 * The owner name the scheduler watchdog expects to find beating
 * (SCHEDULER_EXPECTED_OWNER_NAME, trimmed), or undefined when unset or blank.
 * Set on the services that watch, never derived from their own names: the
 * watcher is not the owner. Deliberately not validated: a name no owner can
 * beat under never matches, and the watchdog then reports the owner missing.
 */
export function resolveExpectedSchedulerOwner(
  env: Env = process.env,
): string | undefined {
  return isSet(env.SCHEDULER_EXPECTED_OWNER_NAME)
    ? env.SCHEDULER_EXPECTED_OWNER_NAME.trim()
    : undefined;
}

/**
 * NEST_PROCESS_ROLE, the role a deployment declares for this process (the
 * cron-ownership boot check, common/process-role.ts): the literal `api` (the
 * HTTP entry point, dist/main) or `worker` (dist/worker). Blank counts as
 * unset; anything else, a padded or upper-case spelling included, is
 * invalid and refused at boot.
 */
export type NestProcessRole = 'api' | 'worker' | 'invalid' | 'unset';

export function resolveNestProcessRole(
  env: Env = process.env,
): NestProcessRole {
  const raw = env.NEST_PROCESS_ROLE;
  if (!isSet(raw)) return 'unset';
  return raw === 'api' || raw === 'worker' ? raw : 'invalid';
}

/** The platform-neutral names whose presence turns the boot line on. */
const PLATFORM_IDENTITY_NAMES = [
  'DEPLOY_ENV',
  'DEPLOY_REVISION',
  'SCHEDULER_OWNER_NAME',
  'SCHEDULER_EXPECTED_OWNER_NAME',
  'NEST_PROCESS_ROLE',
] as const;

/**
 * One greppable boot line stating which name decided each identity, or null
 * when no platform-neutral name is set, so a Railway deployment that sets
 * none logs exactly what it logged before. Sources only, never values.
 */
export function describePlatformIdentity(
  env: Env = process.env,
): string | null {
  if (!PLATFORM_IDENTITY_NAMES.some((name) => isSet(env[name]))) return null;
  const expectedOwner = resolveExpectedSchedulerOwner(env) ? 'set' : 'unset';
  return (
    `platform-identity env_source=${resolveDeployEnvironment(env).source} ` +
    `revision_source=${resolveDeployRevision(env).source} ` +
    `scheduler_owner_source=${resolveSchedulerOwnerName(env).source} ` +
    `expected_scheduler_owner=${expectedOwner} ` +
    `process_role=${resolveNestProcessRole(env)}`
  );
}
