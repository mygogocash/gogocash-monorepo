import {
  attestSolanaEnvironment,
  expectedSiwsPins,
  isLoopbackMongoUri,
  solanaAttestedEnvironmentName,
  type SolanaDeploymentIdentity,
  type SolanaEnvAttestationInput,
} from './solana-env-attestation';
import type { SolanaCluster } from './solana-cluster-pins';

const LOOPBACK = 'mongodb://127.0.0.1:27017/gogocash';
const HOSTED = 'mongodb+srv://user:pw@cluster0.example.mongodb.net/gogocash';

const MAINNET_IDENTITY: SolanaDeploymentIdentity = {
  cluster: 'mainnet',
  genesis_hash: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
  program_id: 'HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje',
  vault: '2eDusayXKM6xkoo86HM2iYjVuJtizTwAL9qvrFpZTinb',
};

function input(
  overrides: Partial<SolanaEnvAttestationInput>,
): SolanaEnvAttestationInput {
  return {
    railwayEnvironmentName: undefined,
    cluster: 'devnet',
    localDevnet: undefined,
    mongoUri: HOSTED,
    pilotApproved: undefined,
    deploymentIdentity: null,
    runningIdentity: null,
    ...overrides,
  };
}

type Row = readonly [
  label: string,
  environment: string | undefined,
  cluster: SolanaCluster | null,
  extra: Partial<SolanaEnvAttestationInput>,
  expected: string,
];

/**
 * Contract §7.7: the rail is usable only on a positive match. `ok:<env>` is a
 * match; anything else names the first failed condition.
 */
const TRUTH_TABLE: readonly Row[] = [
  // preview: devnet only, nothing else required.
  ['preview × devnet', 'preview', 'devnet', {}, 'ok:preview'],
  ['preview × mainnet', 'preview', 'mainnet', {}, 'cluster_not_allowed'],
  ['preview × no cluster', 'preview', null, {}, 'cluster_not_allowed'],
  [
    'preview × devnet ignores the local flags',
    'preview',
    'devnet',
    { localDevnet: 'false', mongoUri: HOSTED },
    'ok:preview',
  ],
  // production: mainnet only, plus pilot approval and the exact marker.
  [
    'production × mainnet, approved, marker equal',
    'production',
    'mainnet',
    {
      pilotApproved: 'true',
      deploymentIdentity: MAINNET_IDENTITY,
      runningIdentity: MAINNET_IDENTITY,
    },
    'ok:production',
  ],
  [
    'production × devnet',
    'production',
    'devnet',
    {
      pilotApproved: 'true',
      deploymentIdentity: MAINNET_IDENTITY,
      runningIdentity: MAINNET_IDENTITY,
    },
    'cluster_not_allowed',
  ],
  ['production × no cluster', 'production', null, {}, 'cluster_not_allowed'],
  [
    'production × mainnet, pilot unset',
    'production',
    'mainnet',
    { deploymentIdentity: MAINNET_IDENTITY, runningIdentity: MAINNET_IDENTITY },
    'pilot_not_approved',
  ],
  [
    'production × mainnet, pilot TRUE (not the literal)',
    'production',
    'mainnet',
    {
      pilotApproved: 'TRUE',
      deploymentIdentity: MAINNET_IDENTITY,
      runningIdentity: MAINNET_IDENTITY,
    },
    'pilot_not_approved',
  ],
  [
    'production × mainnet, approved, no marker',
    'production',
    'mainnet',
    { pilotApproved: 'true', runningIdentity: MAINNET_IDENTITY },
    'deployment_identity_missing',
  ],
  [
    'production × mainnet, approved, running identity unformed',
    'production',
    'mainnet',
    { pilotApproved: 'true', deploymentIdentity: MAINNET_IDENTITY },
    'deployment_identity_mismatch',
  ],
  [
    'production × mainnet, marker vault differs',
    'production',
    'mainnet',
    {
      pilotApproved: 'true',
      deploymentIdentity: { ...MAINNET_IDENTITY, vault: 'x' },
      runningIdentity: MAINNET_IDENTITY,
    },
    'deployment_identity_mismatch',
  ],
  [
    'production × mainnet, marker program differs only in case',
    'production',
    'mainnet',
    {
      pilotApproved: 'true',
      deploymentIdentity: {
        ...MAINNET_IDENTITY,
        program_id: MAINNET_IDENTITY.program_id.toLowerCase(),
      },
      runningIdentity: MAINNET_IDENTITY,
    },
    'deployment_identity_mismatch',
  ],
  [
    'production × mainnet, marker genesis differs',
    'production',
    'mainnet',
    {
      pilotApproved: 'true',
      deploymentIdentity: {
        ...MAINNET_IDENTITY,
        genesis_hash: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
      },
      runningIdentity: MAINNET_IDENTITY,
    },
    'deployment_identity_mismatch',
  ],
  [
    'production × mainnet, marker cluster differs',
    'production',
    'mainnet',
    {
      pilotApproved: 'true',
      deploymentIdentity: { ...MAINNET_IDENTITY, cluster: 'devnet' },
      runningIdentity: MAINNET_IDENTITY,
    },
    'deployment_identity_mismatch',
  ],
  // absent (local): devnet only, the explicit flag, and a loopback Mongo.
  [
    'local × devnet, flag, loopback',
    undefined,
    'devnet',
    { localDevnet: 'true', mongoUri: LOOPBACK },
    'ok:local',
  ],
  [
    'blank name counts as local',
    '',
    'devnet',
    { localDevnet: 'true', mongoUri: 'mongodb://localhost/gogocash' },
    'ok:local',
  ],
  [
    'local × mainnet',
    undefined,
    'mainnet',
    { localDevnet: 'true', mongoUri: LOOPBACK },
    'cluster_not_allowed',
  ],
  [
    'local × devnet, flag unset',
    undefined,
    'devnet',
    { mongoUri: LOOPBACK },
    'local_devnet_not_opted_in',
  ],
  [
    'local × devnet, flag 1 (not the literal)',
    undefined,
    'devnet',
    { localDevnet: '1', mongoUri: LOOPBACK },
    'local_devnet_not_opted_in',
  ],
  [
    'local × devnet, hosted Mongo',
    undefined,
    'devnet',
    { localDevnet: 'true', mongoUri: HOSTED },
    'mongo_not_loopback',
  ],
  [
    'local × devnet, no Mongo URI',
    undefined,
    'devnet',
    { localDevnet: 'true', mongoUri: undefined },
    'mongo_not_loopback',
  ],
  // any other value: nothing is allowed.
  ['staging × devnet', 'staging', 'devnet', {}, 'environment_not_allowed'],
  [
    'Production (case) × mainnet',
    'Production',
    'mainnet',
    {
      pilotApproved: 'true',
      deploymentIdentity: MAINNET_IDENTITY,
      runningIdentity: MAINNET_IDENTITY,
    },
    'environment_not_allowed',
  ],
  [
    'padded preview × devnet',
    ' preview',
    'devnet',
    {},
    'environment_not_allowed',
  ],
  [
    'other × devnet with the local flags',
    'development',
    'devnet',
    { localDevnet: 'true', mongoUri: LOOPBACK },
    'environment_not_allowed',
  ],
];

describe('attestSolanaEnvironment (contract §7.7 truth table)', () => {
  it.each(TRUTH_TABLE)(
    '%s',
    (_label, environment, cluster, extra, expected) => {
      const result = attestSolanaEnvironment(
        input({ railwayEnvironmentName: environment, cluster, ...extra }),
      );
      expect(result.ok ? `ok:${result.environment}` : result.reason).toBe(
        expected,
      );
    },
  );

  it('never reads the marker outside production', () => {
    // A marker that matches nothing must not matter on preview or local.
    const marker = { ...MAINNET_IDENTITY, vault: 'not-a-vault' };
    expect(
      attestSolanaEnvironment(
        input({
          railwayEnvironmentName: 'preview',
          deploymentIdentity: marker,
        }),
      ).ok,
    ).toBe(true);
  });
});

describe('isLoopbackMongoUri', () => {
  it.each([
    ['mongodb://127.0.0.1:27017/gogocash', true],
    ['mongodb://localhost/gogocash?replicaSet=rs0', true],
    ['mongodb://user:secret@localhost:27017/gogocash', true],
    ['mongodb://[::1]:27017/gogocash', true],
    ['mongodb://localhost:27017,127.0.0.1:27018/gogocash', true],
    ['mongodb://localhost:27017,db.example.com:27017/gogocash', false],
    ['mongodb://localhost.example.com/gogocash', false],
    ['mongodb+srv://localhost/gogocash', false],
    ['mongodb://10.0.0.5/gogocash', false],
    ['not a uri', false],
    ['', false],
  ])('%s → %s', (uri, expected) => {
    expect(isLoopbackMongoUri(uri)).toBe(expected);
  });

  it('treats an absent URI as not loopback', () => {
    expect(isLoopbackMongoUri(undefined)).toBe(false);
  });
});

describe('expectedSiwsPins (contract §7.7, §4.4)', () => {
  it('pins production to app.gogocash.co', () => {
    expect(expectedSiwsPins('production')).toEqual({
      domain: 'app.gogocash.co',
      uri: 'https://app.gogocash.co',
    });
  });

  it.each([['preview'], [undefined], [''], ['staging']])(
    'pins %s (preview, local and any other) to the staging row',
    (environment) => {
      expect(expectedSiwsPins(environment)).toEqual({
        domain: 'app-staging.gogocash.co',
        uri: 'https://app-staging.gogocash.co',
      });
    },
  );
});

/**
 * P1 step 3: the name the rail attests comes from common/platform-identity.ts.
 * With only Railway's name it is that name, raw, so every exact comparison
 * above still sees what it saw. A DEPLOY_ENV that disagrees with Railway's is
 * a name no row allows.
 */
describe('solanaAttestedEnvironmentName', () => {
  it.each([
    ['nothing set', {}, undefined],
    ['Railway only', { RAILWAY_ENVIRONMENT_NAME: 'preview' }, 'preview'],
    [
      'Railway only, padded',
      { RAILWAY_ENVIRONMENT_NAME: ' preview' },
      ' preview',
    ],
    ['DEPLOY_ENV only', { DEPLOY_ENV: 'production' }, 'production'],
  ])('given %s > then %j', (_label, env, expected) => {
    expect(solanaAttestedEnvironmentName(env)).toBe(expected);
  });

  it('given a disagreement > then no row attests it, and the staging SIWS row is expected', () => {
    const name = solanaAttestedEnvironmentName({
      DEPLOY_ENV: 'production',
      RAILWAY_ENVIRONMENT_NAME: 'preview',
    });
    for (const cluster of ['devnet', 'mainnet'] as const) {
      expect(
        attestSolanaEnvironment(
          input({
            railwayEnvironmentName: name,
            cluster,
            localDevnet: 'true',
            mongoUri: LOOPBACK,
            pilotApproved: 'true',
            deploymentIdentity: MAINNET_IDENTITY,
            runningIdentity: MAINNET_IDENTITY,
          }),
        ),
      ).toEqual({
        ok: false,
        environment: 'other',
        reason: 'environment_not_allowed',
      });
    }
    expect(expectedSiwsPins(name).domain).toBe('app-staging.gogocash.co');
  });
});
