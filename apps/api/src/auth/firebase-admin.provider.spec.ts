jest.mock('firebase-admin/app', () => ({
  applicationDefault: jest.fn(() => ({ type: 'adc' })),
  cert: jest.fn((serviceAccount: object) => ({
    type: 'cert',
    serviceAccount,
  })),
  getApps: jest.fn(() => []),
  initializeApp: jest.fn(),
}));

jest.mock('firebase-admin/auth', () => ({
  getAuth: jest.fn(() => ({ verifyIdToken: jest.fn() })),
}));

describe('getAdminAuth', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv };
    jest.clearAllMocks();
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('getAdminAuth > given FIREBASE_PROJECT_ID only > then initializes without ADC', () => {
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    process.env.FIREBASE_PROJECT_ID = 'gogocash-staging';

    // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
    const adminApp = require('firebase-admin/app');
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
    const { getAdminAuth } = require('./firebase-admin.provider');

    getAdminAuth();

    expect(adminApp.initializeApp).toHaveBeenCalledWith({
      projectId: 'gogocash-staging',
    });
    expect(adminApp.applicationDefault).not.toHaveBeenCalled();
  });

  it('getAdminAuth > given GOOGLE_APPLICATION_CREDENTIALS > then initializes with ADC', () => {
    process.env.FIREBASE_PROJECT_ID = 'gogocash-staging';
    process.env.GOOGLE_APPLICATION_CREDENTIALS = '/secrets/gcs-sa.json';

    // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
    const adminApp = require('firebase-admin/app');
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
    const { getAdminAuth } = require('./firebase-admin.provider');

    getAdminAuth();

    expect(adminApp.initializeApp).toHaveBeenCalledWith({
      projectId: 'gogocash-staging',
      credential: { type: 'adc' },
    });
    expect(adminApp.applicationDefault).toHaveBeenCalled();
  });

  // #2781 — deleting a Firebase user is a privileged Admin call, unlike token
  // verification. Railway cannot mount a key file, so the worker takes the
  // service-account key as a variable instead.
  describe('FIREBASE_SERVICE_ACCOUNT_JSON', () => {
    const serviceAccount = {
      type: 'service_account',
      project_id: 'gogocash-production',
      client_email: 'erasure@gogocash-production.iam.gserviceaccount.com',
      private_key: 'test-only-not-a-real-key',
    };

    it('getAdminAuth > given a service-account key for the same project > then initializes with that key', () => {
      process.env.FIREBASE_PROJECT_ID = 'gogocash-production';
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON =
        JSON.stringify(serviceAccount);
      delete process.env.GOOGLE_APPLICATION_CREDENTIALS;

      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
      const adminApp = require('firebase-admin/app');
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
      const { getAdminAuth } = require('./firebase-admin.provider');

      getAdminAuth();

      expect(adminApp.cert).toHaveBeenCalledWith(serviceAccount);
      expect(adminApp.initializeApp).toHaveBeenCalledWith({
        projectId: 'gogocash-production',
        credential: { type: 'cert', serviceAccount },
      });
    });

    it('getAdminAuth > given a key that is not valid JSON > then fails naming the variable, never echoing its content', () => {
      process.env.FIREBASE_PROJECT_ID = 'gogocash-production';
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON = '{"private_key": "abc-secret';

      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
      const adminApp = require('firebase-admin/app');
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
      const { getAdminAuth } = require('./firebase-admin.provider');

      let thrown: unknown;
      try {
        getAdminAuth();
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as Error).message).toContain(
        'FIREBASE_SERVICE_ACCOUNT_JSON',
      );
      expect((thrown as Error).message).not.toContain('abc-secret');
      expect(adminApp.initializeApp).not.toHaveBeenCalled();
    });

    it('getAdminAuth > given a key for a different project > then refuses it instead of acting on the wrong users', () => {
      process.env.FIREBASE_PROJECT_ID = 'gogocash-production';
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON = JSON.stringify({
        ...serviceAccount,
        project_id: 'gogocash-staging',
      });

      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
      const adminApp = require('firebase-admin/app');
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
      const { getAdminAuth } = require('./firebase-admin.provider');

      expect(() => getAdminAuth()).toThrow(
        /gogocash-staging.*gogocash-production/,
      );
      expect(adminApp.initializeApp).not.toHaveBeenCalled();
    });
  });

  // #2798 — a login minted by the old (cutover) project can only be removed
  // by that project, with a key of its own.
  describe('FIREBASE_SECONDARY_SERVICE_ACCOUNT_JSON', () => {
    const oldProjectKey = {
      type: 'service_account',
      project_id: 'gogocash-staging',
      client_email: 'erasure@gogocash-staging.iam.gserviceaccount.com',
      private_key: 'test-only-not-a-real-key',
    };

    it('getSecondaryAdminAuth > given a key for the old project > then the old-project app uses that key', () => {
      process.env.FIREBASE_PROJECT_ID = 'gogocash-production';
      process.env.FIREBASE_SECONDARY_PROJECT_ID = 'gogocash-staging';
      process.env.FIREBASE_SECONDARY_SERVICE_ACCOUNT_JSON =
        JSON.stringify(oldProjectKey);

      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
      const adminApp = require('firebase-admin/app');
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
      const { getSecondaryAdminAuth } = require('./firebase-admin.provider');

      getSecondaryAdminAuth();

      expect(adminApp.initializeApp).toHaveBeenCalledWith(
        {
          projectId: 'gogocash-staging',
          credential: { type: 'cert', serviceAccount: oldProjectKey },
        },
        'cutover-secondary',
      );
    });

    it('getSecondaryAdminAuth > given a key for a different project > then refuses it', () => {
      process.env.FIREBASE_PROJECT_ID = 'gogocash-production';
      process.env.FIREBASE_SECONDARY_PROJECT_ID = 'gogocash-staging';
      process.env.FIREBASE_SECONDARY_SERVICE_ACCOUNT_JSON = JSON.stringify({
        ...oldProjectKey,
        project_id: 'gogocash-production',
      });

      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
      const adminApp = require('firebase-admin/app');
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
      const { getSecondaryAdminAuth } = require('./firebase-admin.provider');

      expect(() => getSecondaryAdminAuth()).toThrow(
        /FIREBASE_SECONDARY_SERVICE_ACCOUNT_JSON.*gogocash-production.*gogocash-staging/,
      );
      expect(adminApp.initializeApp).not.toHaveBeenCalled();
    });

    it('getSecondaryAdminAuth > given no key > then the old project still verifies logins as before, with no credential', () => {
      process.env.FIREBASE_PROJECT_ID = 'gogocash-production';
      process.env.FIREBASE_SECONDARY_PROJECT_ID = 'gogocash-staging';
      delete process.env.FIREBASE_SECONDARY_SERVICE_ACCOUNT_JSON;

      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
      const adminApp = require('firebase-admin/app');
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
      const { getSecondaryAdminAuth } = require('./firebase-admin.provider');

      getSecondaryAdminAuth();

      expect(adminApp.initializeApp).toHaveBeenCalledWith(
        { projectId: 'gogocash-staging' },
        'cutover-secondary',
      );
    });

    it('resolvePrivilegedSecondaryAdminAuth > given secondary project and key > then uses cert() only, never applicationDefault', () => {
      process.env.FIREBASE_PROJECT_ID = 'gogocash-production';
      process.env.FIREBASE_SECONDARY_PROJECT_ID = 'gogocash-staging';
      process.env.FIREBASE_SECONDARY_SERVICE_ACCOUNT_JSON =
        JSON.stringify(oldProjectKey);
      process.env.GOOGLE_APPLICATION_CREDENTIALS = '/secrets/adc.json';

      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
      const adminApp = require('firebase-admin/app');
      adminApp.initializeApp.mockImplementation(
        (options: object, name?: string) => ({
          name: name ?? '[DEFAULT]',
          options,
        }),
      );
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
      const {
        resolvePrivilegedSecondaryAdminAuth,
      } = require('./firebase-admin.provider');

      const resolved = resolvePrivilegedSecondaryAdminAuth();
      expect(resolved.status).toBe('ready');
      expect(adminApp.cert).toHaveBeenCalledWith(oldProjectKey);
      expect(adminApp.applicationDefault).not.toHaveBeenCalled();
      expect(adminApp.initializeApp).toHaveBeenCalledWith(
        {
          projectId: 'gogocash-staging',
          credential: { type: 'cert', serviceAccount: oldProjectKey },
        },
        'cutover-secondary',
      );
    });

    it('resolvePrivilegedSecondaryAdminAuth > given secondary project without key > then missing_credential', () => {
      process.env.FIREBASE_PROJECT_ID = 'gogocash-production';
      process.env.FIREBASE_SECONDARY_PROJECT_ID = 'gogocash-staging';
      delete process.env.FIREBASE_SECONDARY_SERVICE_ACCOUNT_JSON;

      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
      const {
        resolvePrivilegedSecondaryAdminAuth,
      } = require('./firebase-admin.provider');

      expect(resolvePrivilegedSecondaryAdminAuth()).toEqual({
        status: 'missing_credential',
      });
    });

    it('resolvePrivilegedSecondaryAdminAuth > given no secondary project > then none', () => {
      process.env.FIREBASE_PROJECT_ID = 'gogocash-production';
      delete process.env.FIREBASE_SECONDARY_PROJECT_ID;

      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
      const {
        resolvePrivilegedSecondaryAdminAuth,
      } = require('./firebase-admin.provider');

      expect(resolvePrivilegedSecondaryAdminAuth()).toEqual({
        status: 'none',
      });
    });
  });

  describe('hasFirebasePrivilegedCredential (no boot exit)', () => {
    it('given no FIREBASE_SERVICE_ACCOUNT_JSON > then reports false without throwing', () => {
      delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
      process.env.GOOGLE_APPLICATION_CREDENTIALS = '/secrets/adc.json';

      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
      const {
        hasFirebasePrivilegedCredential,
      } = require('./firebase-admin.provider');

      expect(hasFirebasePrivilegedCredential()).toBe(false);
    });

    it('given FIREBASE_SERVICE_ACCOUNT_JSON present > then reports true', () => {
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON =
        '{"project_id":"gogocash-production"}';

      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
      const {
        hasFirebasePrivilegedCredential,
      } = require('./firebase-admin.provider');

      expect(hasFirebasePrivilegedCredential()).toBe(true);
    });
  });

  /**
   * #6912 fix round 1 (M1): no other spec runs these gates, because every
   * spec that imports this provider mocks it. Each conjunct and each trim
   * boundary gets a step here that fails on an answer when it is dropped.
   * The gates are called with no argument, as user.service.ts calls them, so
   * they read process.env.
   */
  describe('credential gates: each conjunct and trim boundary', () => {
    // Every key the gates read is set or removed in each step, so a value in
    // the runner's own environment cannot reach an answer.
    const firebaseEnv = (values: Record<string, string>) => {
      for (const key of [
        'FIREBASE_PROJECT_ID',
        'FIREBASE_SECONDARY_PROJECT_ID',
        'FIREBASE_SERVICE_ACCOUNT_JSON',
        'FIREBASE_SECONDARY_SERVICE_ACCOUNT_JSON',
        'GOOGLE_APPLICATION_CREDENTIALS',
      ]) {
        delete process.env[key];
      }
      Object.assign(process.env, values);
    };
    const requireGates = () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
      const adminApp = require('firebase-admin/app');
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
      const provider = require('./firebase-admin.provider');
      return { adminApp, provider };
    };

    // The documented way to turn the cutover fallback off (provider lines
    // 83-89). Answering missing_credential here would defer every primary
    // not-found login for a key that does not exist, so the queue never drains.
    it('resolvePrivilegedSecondaryAdminAuth > given the secondary project id equals the primary > then none', () => {
      firebaseEnv({
        FIREBASE_PROJECT_ID: 'gogocash-production',
        FIREBASE_SECONDARY_PROJECT_ID: 'gogocash-production',
      });
      const { adminApp, provider } = requireGates();

      expect(provider.resolvePrivilegedSecondaryAdminAuth()).toEqual({
        status: 'none',
      });
      expect(provider.isFirebaseSecondaryProjectConfigured()).toBe(false);
      expect(adminApp.initializeApp).not.toHaveBeenCalled();
    });

    it.each([
      ['the primary id', '  gogocash-production\n', 'gogocash-production'],
      ['the secondary id', 'gogocash-production', '\tgogocash-production  '],
    ])(
      'resolvePrivilegedSecondaryAdminAuth > given %s padded with whitespace, equal to the other once trimmed > then none',
      (_padded, primaryId, secondaryId) => {
        firebaseEnv({
          FIREBASE_PROJECT_ID: primaryId,
          FIREBASE_SECONDARY_PROJECT_ID: secondaryId,
        });
        const { provider } = requireGates();

        expect(provider.resolvePrivilegedSecondaryAdminAuth()).toEqual({
          status: 'none',
        });
        expect(provider.isFirebaseSecondaryProjectConfigured()).toBe(false);
      },
    );

    it('resolvePrivilegedSecondaryAdminAuth > given a whitespace-only secondary project id > then none', () => {
      firebaseEnv({
        FIREBASE_PROJECT_ID: 'gogocash-production',
        FIREBASE_SECONDARY_PROJECT_ID: ' \t\n ',
      });
      const { provider } = requireGates();

      expect(provider.resolvePrivilegedSecondaryAdminAuth()).toEqual({
        status: 'none',
      });
      expect(provider.isFirebaseSecondaryProjectConfigured()).toBe(false);
    });

    // A blank key is no key: the soft-skip must still run, and the cutover
    // project must not get a client without a credential (the ADC
    // fall-through resolvePrivilegedSecondaryAdminAuth promises never happens).
    it('hasFirebasePrivilegedCredential and resolvePrivilegedSecondaryAdminAuth > given whitespace-only values for both keys > then false and missing_credential, with no client built', () => {
      firebaseEnv({
        FIREBASE_PROJECT_ID: 'gogocash-production',
        FIREBASE_SECONDARY_PROJECT_ID: 'gogocash-staging',
        FIREBASE_SERVICE_ACCOUNT_JSON: ' \n\t ',
        FIREBASE_SECONDARY_SERVICE_ACCOUNT_JSON: '\t \n',
      });
      const { adminApp, provider } = requireGates();

      expect(provider.hasFirebasePrivilegedCredential()).toBe(false);
      expect(provider.resolvePrivilegedSecondaryAdminAuth()).toEqual({
        status: 'missing_credential',
      });
      expect(adminApp.initializeApp).not.toHaveBeenCalled();
    });
  });

  describe('dual-project verification window (FIREBASE_SECONDARY_PROJECT_ID)', () => {
    const requireFresh = () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
      const adminApp = require('firebase-admin/app');
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
      const adminAuth = require('firebase-admin/auth');
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
      const provider = require('./firebase-admin.provider');
      // Named-app init must return an app handle (like the real SDK) so
      // getAuth(app) can route to the secondary project.
      adminApp.initializeApp.mockImplementation(
        (options: object, name?: string) => ({
          name: name ?? '[DEFAULT]',
          options,
        }),
      );
      return { adminApp, adminAuth, provider };
    };

    const wireAuths = (
      adminAuth: { getAuth: jest.Mock },
      primary: { verifyIdToken: jest.Mock },
      secondary: { verifyIdToken: jest.Mock },
    ) => {
      // getAuth() with no app = default (primary); with a named app = secondary.
      adminAuth.getAuth.mockImplementation((app?: { name: string }) =>
        app ? secondary : primary,
      );
    };

    it('verifyFirebaseIdToken > given the primary project verifies > then the secondary is never consulted', async () => {
      process.env.FIREBASE_PROJECT_ID = 'gogocash-7518f';
      process.env.FIREBASE_SECONDARY_PROJECT_ID = 'gogocash-staging';
      const { adminAuth, provider } = requireFresh();
      const primary = {
        verifyIdToken: jest.fn().mockResolvedValue({ uid: 'prod-uid' }),
      };
      const secondary = { verifyIdToken: jest.fn() };
      wireAuths(adminAuth, primary, secondary);

      await expect(provider.verifyFirebaseIdToken('tok')).resolves.toEqual({
        uid: 'prod-uid',
      });
      expect(secondary.verifyIdToken).not.toHaveBeenCalled();
    });

    it('verifyFirebaseIdToken > given primary rejects and a secondary is configured > then the primary error propagates and the secondary is never consulted', async () => {
      process.env.FIREBASE_PROJECT_ID = 'gogocash-7518f';
      process.env.FIREBASE_SECONDARY_PROJECT_ID = 'gogocash-staging';
      const { adminApp, adminAuth, provider } = requireFresh();
      const primary = {
        verifyIdToken: jest
          .fn()
          .mockRejectedValue(new Error('aud mismatch (staging token)')),
      };
      const secondary = {
        verifyIdToken: jest.fn().mockResolvedValue({ uid: 'staging-uid' }),
      };
      wireAuths(adminAuth, primary, secondary);

      await expect(provider.verifyFirebaseIdToken('tok')).rejects.toThrow(
        'aud mismatch (staging token)',
      );
      expect(secondary.verifyIdToken).not.toHaveBeenCalled();
      expect(adminApp.initializeApp).not.toHaveBeenCalledWith(
        { projectId: 'gogocash-staging' },
        expect.any(String),
      );
    });

    it('verifyFirebaseIdTokenWithProject > given the primary project verifies > then reports primary and never consults the secondary', async () => {
      process.env.FIREBASE_PROJECT_ID = 'gogocash-7518f';
      process.env.FIREBASE_SECONDARY_PROJECT_ID = 'gogocash-staging';
      const { adminAuth, provider } = requireFresh();
      const primary = {
        verifyIdToken: jest.fn().mockResolvedValue({ uid: 'prod-uid' }),
      };
      const secondary = { verifyIdToken: jest.fn() };
      wireAuths(adminAuth, primary, secondary);

      await expect(
        provider.verifyFirebaseIdTokenWithProject('tok'),
      ).resolves.toEqual({ decoded: { uid: 'prod-uid' }, project: 'primary' });
      expect(secondary.verifyIdToken).not.toHaveBeenCalled();
    });

    it('verifyFirebaseIdTokenWithProject > given only the secondary project verifies > then reports secondary', async () => {
      process.env.FIREBASE_PROJECT_ID = 'gogocash-7518f';
      process.env.FIREBASE_SECONDARY_PROJECT_ID = 'gogocash-staging';
      const { adminAuth, provider } = requireFresh();
      const primary = {
        verifyIdToken: jest
          .fn()
          .mockRejectedValue(new Error('aud mismatch (staging token)')),
      };
      const secondary = {
        verifyIdToken: jest.fn().mockResolvedValue({ uid: 'staging-uid' }),
      };
      wireAuths(adminAuth, primary, secondary);

      await expect(
        provider.verifyFirebaseIdTokenWithProject('tok'),
      ).resolves.toEqual({
        decoded: { uid: 'staging-uid' },
        project: 'secondary',
      });
    });

    it('verifyFirebaseIdTokenWithProject > given BOTH projects reject > then the primary error propagates', async () => {
      process.env.FIREBASE_PROJECT_ID = 'gogocash-7518f';
      process.env.FIREBASE_SECONDARY_PROJECT_ID = 'gogocash-staging';
      const { adminAuth, provider } = requireFresh();
      const primary = {
        verifyIdToken: jest.fn().mockRejectedValue(new Error('primary-error')),
      };
      const secondary = {
        verifyIdToken: jest
          .fn()
          .mockRejectedValue(new Error('secondary-error')),
      };
      wireAuths(adminAuth, primary, secondary);

      await expect(
        provider.verifyFirebaseIdTokenWithProject('tok'),
      ).rejects.toThrow('primary-error');
    });

    it('verifyFirebaseIdToken > given primary rejects and NO secondary configured > then the primary error propagates', async () => {
      process.env.FIREBASE_PROJECT_ID = 'gogocash-7518f';
      delete process.env.FIREBASE_SECONDARY_PROJECT_ID;
      const { adminAuth, provider } = requireFresh();
      const primary = {
        verifyIdToken: jest.fn().mockRejectedValue(new Error('aud mismatch')),
      };
      const secondary = { verifyIdToken: jest.fn() };
      wireAuths(adminAuth, primary, secondary);

      await expect(provider.verifyFirebaseIdToken('tok')).rejects.toThrow(
        'aud mismatch',
      );
      expect(secondary.verifyIdToken).not.toHaveBeenCalled();
    });

    it('verifyFirebaseIdToken > given BOTH projects reject > then the primary error (not the secondary one) propagates', async () => {
      process.env.FIREBASE_PROJECT_ID = 'gogocash-7518f';
      process.env.FIREBASE_SECONDARY_PROJECT_ID = 'gogocash-staging';
      const { adminAuth, provider } = requireFresh();
      const primary = {
        verifyIdToken: jest.fn().mockRejectedValue(new Error('primary-error')),
      };
      const secondary = {
        verifyIdToken: jest
          .fn()
          .mockRejectedValue(new Error('secondary-error')),
      };
      wireAuths(adminAuth, primary, secondary);

      await expect(provider.verifyFirebaseIdToken('tok')).rejects.toThrow(
        'primary-error',
      );
    });

    it('getSecondaryAdminAuth > given the secondary equals the primary > then no fallback app is created', () => {
      process.env.FIREBASE_PROJECT_ID = 'gogocash-7518f';
      process.env.FIREBASE_SECONDARY_PROJECT_ID = 'gogocash-7518f';
      const { provider } = requireFresh();

      expect(provider.getSecondaryAdminAuth()).toBeNull();
    });
  });

  it('getAdminAuth > given missing FIREBASE_PROJECT_ID > then throws before initializeApp', () => {
    delete process.env.FIREBASE_PROJECT_ID;
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS;

    // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
    const adminApp = require('firebase-admin/app');
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.resetModules() needs require
    const { getAdminAuth } = require('./firebase-admin.provider');

    expect(() => getAdminAuth()).toThrow(/FIREBASE_PROJECT_ID/);
    expect(adminApp.initializeApp).not.toHaveBeenCalled();
  });
});
