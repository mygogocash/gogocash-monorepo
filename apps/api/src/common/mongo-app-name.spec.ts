import mongoose from 'mongoose';

import {
  describeMongoAppName,
  LOCAL_MONGO_APP_NAME,
  mongoAppNameOption,
  mongoUriHasAppName,
  resolveMongoAppName,
  SCRIPT_MONGO_APP_NAME_PREFIX,
  scriptMongoAppNameOption,
} from './mongo-app-name';

const URI = 'mongodb://127.0.0.1:27017/gogocash';

describe('Mongo driver appName (#3015 S1)', () => {
  describe('resolveMongoAppName', () => {
    it('names each Railway service after itself, so the API and the worker differ', () => {
      expect(
        resolveMongoAppName({ RAILWAY_SERVICE_NAME: 'gogocash-api' }),
      ).toBe('gogocash-api');
      expect(
        resolveMongoAppName({ RAILWAY_SERVICE_NAME: 'gogocash-worker' }),
      ).toBe('gogocash-worker');
    });

    it('falls back to the local name off Railway', () => {
      expect(LOCAL_MONGO_APP_NAME).toBe('gogocash-api-local');
      expect(resolveMongoAppName({})).toBe('gogocash-api-local');
    });

    it('lets MONGO_APP_NAME override the Railway service name, trimmed', () => {
      expect(
        resolveMongoAppName({
          MONGO_APP_NAME: '  gogocash-api.beta_2  ',
          RAILWAY_SERVICE_NAME: 'gogocash-api',
        }),
      ).toBe('gogocash-api.beta_2');
      expect(resolveMongoAppName({ MONGO_APP_NAME: 'ops-cli' })).toBe(
        'ops-cli',
      );
    });

    it('ignores a MONGO_APP_NAME that is not a short [A-Za-z0-9._-] token', () => {
      for (const bad of [
        '',
        '   ',
        'gogocash api',
        'gogocash/api',
        'user@host',
        'name\nINJECTED',
        'ชื่อ',
        'a'.repeat(129),
      ]) {
        expect(
          resolveMongoAppName({
            MONGO_APP_NAME: bad,
            RAILWAY_SERVICE_NAME: 'gogocash-worker',
          }),
        ).toBe('gogocash-worker');
        expect(resolveMongoAppName({ MONGO_APP_NAME: bad })).toBe(
          'gogocash-api-local',
        );
      }
    });

    it('accepts a token up to the 128-byte handshake limit', () => {
      const longest = 'a'.repeat(128);
      expect(resolveMongoAppName({ MONGO_APP_NAME: longest })).toBe(longest);
    });

    it('names a Cloud Run host after its service, so a rollback host never reads as local', () => {
      expect(resolveMongoAppName({ K_SERVICE: 'gogocash-api' })).toBe(
        'gogocash-api.cloudrun',
      );
      expect(
        resolveMongoAppName({
          K_SERVICE: 'gogocash-api',
          RAILWAY_SERVICE_NAME: 'gogocash-worker',
        }),
      ).toBe('gogocash-worker');
      expect(resolveMongoAppName({ K_SERVICE: 'not a token' })).toBe(
        'gogocash-api-local',
      );
      expect(resolveMongoAppName({ K_SERVICE: 'a'.repeat(120) })).toBe(
        'gogocash-api-local',
      );
    });

    it('ignores a Railway service name that is not a valid token', () => {
      expect(
        resolveMongoAppName({ RAILWAY_SERVICE_NAME: 'Gogo Cash API' }),
      ).toBe('gogocash-api-local');
      expect(resolveMongoAppName({ RAILWAY_SERVICE_NAME: '' })).toBe(
        'gogocash-api-local',
      );
    });
  });

  describe('mongoUriHasAppName', () => {
    it('finds appName in the query string, case-insensitively like the driver', () => {
      for (const uri of [
        `${URI}?appName=ops`,
        `${URI}?appname=ops`,
        `${URI}?APPNAME=ops`,
        `${URI}?retryWrites=true&appName=ops&w=majority`,
        `${URI}?app%4Eame=ops`,
        'mongodb+srv://user:pass@cluster0.example.net/gogocash?appName=ops',
        'mongodb://h1:27017,h2:27017,h3:27017/gogocash?replicaSet=rs0&appName=ops',
        'mongodb://127.0.0.1:27017/?appName=ops',
      ]) {
        expect(mongoUriHasAppName(uri)).toBe(true);
      }
    });

    it('is false when no query parameter is named appName', () => {
      for (const uri of [
        undefined,
        '',
        URI,
        `${URI}?`,
        `${URI}?retryWrites=true&w=majority`,
        `${URI}?xappName=ops`,
        `${URI}?appNameSuffix=ops`,
        'mongodb://user:appName=pass@127.0.0.1:27017/gogocash',
        'mongodb://127.0.0.1:27017/appName',
      ]) {
        expect(mongoUriHasAppName(uri)).toBe(false);
      }
    });
  });

  describe('mongoAppNameOption', () => {
    it('sets appName when the URI carries none', () => {
      expect(
        mongoAppNameOption(URI, { RAILWAY_SERVICE_NAME: 'gogocash-worker' }),
      ).toEqual({ appName: 'gogocash-worker' });
      expect(mongoAppNameOption(undefined, {})).toEqual({
        appName: 'gogocash-api-local',
      });
    });

    it('sets nothing when the URI already names the app, so the URI wins', () => {
      expect(
        mongoAppNameOption(`${URI}?appName=from-uri`, {
          MONGO_APP_NAME: 'from-env',
          RAILWAY_SERVICE_NAME: 'gogocash-api',
        }),
      ).toEqual({});
    });
  });

  describe('describeMongoAppName', () => {
    it('states the announced name and where it came from, in one line', () => {
      expect(
        describeMongoAppName(URI, { RAILWAY_SERVICE_NAME: 'gogocash-worker' }),
      ).toBe('mongo app-name=gogocash-worker source=railway');
      expect(describeMongoAppName(URI, { MONGO_APP_NAME: 'ops-cli' })).toBe(
        'mongo app-name=ops-cli source=override',
      );
      expect(describeMongoAppName(URI, { K_SERVICE: 'gogocash-api' })).toBe(
        'mongo app-name=gogocash-api.cloudrun source=cloudrun',
      );
      expect(describeMongoAppName(URI, {})).toBe(
        'mongo app-name=gogocash-api-local source=local',
      );
    });

    it('never echoes the connection string or its appName value', () => {
      const line = describeMongoAppName(
        'mongodb://user:secret-canary@127.0.0.1:27017/gogocash?appName=uri-canary',
        { MONGO_APP_NAME: 'from-env' },
      );
      expect(line).toBe('mongo app-name=(from uri) source=uri');
      expect(line).not.toContain('canary');
    });
  });

  describe('scriptMongoAppNameOption (#3015 step 2)', () => {
    it('names the script under the gogocash-script- prefix', () => {
      expect(SCRIPT_MONGO_APP_NAME_PREFIX).toBe('gogocash-script-');
      expect(scriptMongoAppNameOption('backfill-referral-codes')).toEqual({
        appName: 'gogocash-script-backfill-referral-codes',
      });
      expect(scriptMongoAppNameOption('missing-orders-cli')).toEqual({
        appName: 'gogocash-script-missing-orders-cli',
      });
    });

    it('ignores MONGO_APP_NAME, RAILWAY_SERVICE_NAME and K_SERVICE, so a script run on the API host never reads as the API', () => {
      const saved = { ...process.env };
      try {
        process.env.MONGO_APP_NAME = 'from-env';
        process.env.RAILWAY_SERVICE_NAME = 'gogocash-api';
        process.env.K_SERVICE = 'gogocash-api';
        expect(scriptMongoAppNameOption('seed-top-brands')).toEqual({
          appName: 'gogocash-script-seed-top-brands',
        });
      } finally {
        process.env = saved;
      }
    });

    it('throws on a name that is not a lowercase [a-z0-9-] token or would pass the 128-byte limit', () => {
      for (const bad of [
        '',
        '-leading-dash',
        'Seed-Top-Brands',
        'seed top brands',
        'seed.top.brands',
        'seed_top_brands',
        'seed/top',
        'ชื่อ',
        'a'.repeat(128 - 'gogocash-script-'.length + 1),
      ]) {
        expect(() => scriptMongoAppNameOption(bad)).toThrow(
          /script Mongo appName/,
        );
      }
      const longest = 'a'.repeat(128 - 'gogocash-script-'.length);
      expect(scriptMongoAppNameOption(longest).appName).toHaveLength(128);
    });
  });

  // The MongoClient constructor parses options without connecting, so these
  // pin the precedence of the driver copy mongoose loads (apps/api also has a
  // second, newer mongodb copy of its own), with no network.
  describe('driver precedence', () => {
    const appNameOf = async (
      uri: string,
      options: Record<string, unknown>,
    ): Promise<string | undefined> => {
      const client = new mongoose.mongo.MongoClient(uri, options);
      try {
        return client.options.appName;
      } finally {
        await client.close();
      }
    };

    it('lets a client option override the URI, which is why the helper stays silent then', async () => {
      await expect(
        appNameOf(`${URI}?appName=from-uri`, { appName: 'from-option' }),
      ).resolves.toBe('from-option');
    });

    it('keeps the URI appName when the helper output is applied', async () => {
      const uri = `${URI}?appName=from-uri`;
      await expect(
        appNameOf(uri, mongoAppNameOption(uri, { MONGO_APP_NAME: 'from-env' })),
      ).resolves.toBe('from-uri');
    });

    it('lets the script name win over a URI appName, as a script inherits the API URI', async () => {
      await expect(
        appNameOf(
          `${URI}?appName=gogocash-api`,
          scriptMongoAppNameOption('seed-top-brands'),
        ),
      ).resolves.toBe('gogocash-script-seed-top-brands');
    });

    it('announces the resolved name when the URI carries none', async () => {
      await expect(
        appNameOf(
          URI,
          mongoAppNameOption(URI, { RAILWAY_SERVICE_NAME: 'gogocash-worker' }),
        ),
      ).resolves.toBe('gogocash-worker');
    });
  });
});
