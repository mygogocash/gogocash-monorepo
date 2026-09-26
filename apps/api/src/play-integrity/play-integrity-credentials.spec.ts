import { readPlayIntegrityServiceAccount } from './play-integrity-credentials';

/**
 * The key file is a live Google credential. Every assertion here checks the
 * OUTCOME only — and that nothing from the value ever comes back out.
 */
const FAKE_KEY = {
  type: 'service_account',
  project_id: 'fake-project',
  client_email: 'fake-sa@fake-project.iam.gserviceaccount.com',
  private_key: 'fake-private-key-material-not-real',
};

function envWith(value: unknown, projectId?: string): NodeJS.ProcessEnv {
  return {
    PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON:
      typeof value === 'string' ? value : JSON.stringify(value),
    ...(projectId === undefined
      ? {}
      : { PLAY_INTEGRITY_GCP_PROJECT_ID: projectId }),
  } as NodeJS.ProcessEnv;
}

function expectNoLeak(result: unknown): void {
  const serialized = JSON.stringify(result);
  expect(serialized).not.toContain('fake-private-key-material-not-real');
  expect(serialized).not.toContain('fake-sa@');
}

describe('readPlayIntegrityServiceAccount', () => {
  it('given unset or blank > then unconfigured as "unset"', () => {
    expect(readPlayIntegrityServiceAccount({} as NodeJS.ProcessEnv)).toEqual({
      ok: false,
      problem: 'unset',
    });
    expect(readPlayIntegrityServiceAccount(envWith('   '))).toEqual({
      ok: false,
      problem: 'unset',
    });
  });

  it('given a valid single-line key > then returns the credentials', () => {
    const result = readPlayIntegrityServiceAccount(envWith(FAKE_KEY));
    expect(result).toEqual({ ok: true, credentials: FAKE_KEY });
  });

  it('given the expected project > then accepts a matching key', () => {
    expect(
      readPlayIntegrityServiceAccount(envWith(FAKE_KEY, 'fake-project')).ok,
    ).toBe(true);
  });

  it('given a key from another project > then refuses it without echoing either id', () => {
    const result = readPlayIntegrityServiceAccount(
      envWith(FAKE_KEY, 'other-project'),
    );
    expect(result).toEqual({ ok: false, problem: 'project_mismatch' });
    expect(JSON.stringify(result)).not.toContain('fake-project');
    expectNoLeak(result);
  });

  it('given unparseable JSON > then "invalid_json" and never the parser message', () => {
    const raw = `{"private_key":"fake-private-key-material-not-real",`;
    const result = readPlayIntegrityServiceAccount(envWith(raw));
    expect(result).toEqual({ ok: false, problem: 'invalid_json' });
    expectNoLeak(result);
  });

  it.each([
    ['an array', ['service_account']],
    ['a string', 'service_account'],
    ['null', null],
  ])('given %s > then "invalid_json"', (_label, value) => {
    expect(readPlayIntegrityServiceAccount(envWith(value))).toEqual({
      ok: false,
      problem: 'invalid_json',
    });
  });

  it('given a non-service-account credential > then "not_service_account"', () => {
    const result = readPlayIntegrityServiceAccount(
      envWith({ ...FAKE_KEY, type: 'authorized_user' }),
    );
    expect(result).toEqual({ ok: false, problem: 'not_service_account' });
    expectNoLeak(result);
  });

  it.each(['client_email', 'private_key'])(
    'given no %s > then "missing_fields"',
    (field) => {
      const key: Record<string, unknown> = { ...FAKE_KEY };
      delete key[field];
      const result = readPlayIntegrityServiceAccount(envWith(key));
      expect(result).toEqual({ ok: false, problem: 'missing_fields' });
      expectNoLeak(result);
    },
  );

  it('given a blank private_key > then "missing_fields"', () => {
    expect(
      readPlayIntegrityServiceAccount(
        envWith({ ...FAKE_KEY, private_key: ' ' }),
      ),
    ).toEqual({ ok: false, problem: 'missing_fields' });
  });
});
