import { Logger } from '@nestjs/common';

import { PlayIntegrityDecoder } from './play-integrity-decoder';

jest.mock('googleapis', () => {
  const decodeIntegrityToken = jest.fn();
  const GoogleAuth = jest.fn(function GoogleAuth(this: object, options) {
    Object.assign(this, { options });
  });
  const playintegrity = jest.fn(() => ({ v1: { decodeIntegrityToken } }));
  return {
    google: { auth: { GoogleAuth }, playintegrity },
    __mocks: { decodeIntegrityToken, GoogleAuth, playintegrity },
  };
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { __mocks } = require('googleapis') as {
  __mocks: {
    decodeIntegrityToken: jest.Mock;
    GoogleAuth: jest.Mock;
    playintegrity: jest.Mock;
  };
};

// Obviously fake credential and token. The assertions below check that neither
// ever comes back out of the decoder — not in a result, not in a log line.
const FAKE_PRIVATE_KEY = 'fake-private-key-material-not-real';
const FAKE_KEY = {
  type: 'service_account',
  project_id: 'fake-project',
  client_email: 'fake-sa@fake-project.iam.gserviceaccount.com',
  private_key: FAKE_PRIVATE_KEY,
};
const TOKEN = 'fake.integrity.token.value-that-must-never-be-logged';

const ENV_KEYS = [
  'PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON',
  'PLAY_INTEGRITY_GCP_PROJECT_ID',
  'PLAY_INTEGRITY_DECODE_TIMEOUT_MS',
] as const;

const DECODE_URL =
  'https://playintegrity.googleapis.com/v1/co.gogocash.app:decodeIntegrityToken';
const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
// The error body Google APIs send when they refuse a request's arguments.
const DECODE_REFUSAL_BODY = {
  error: {
    code: 400,
    message: 'Integrity token cannot be decoded due to invalid arguments.',
    status: 'INVALID_ARGUMENT',
  },
};
// The error body the OAuth token endpoint sends when it refuses the
// service-account credential (for example a deleted or rotated key).
const OAUTH_REFUSAL_BODY = {
  error: 'invalid_grant',
  error_description: 'Invalid JWT Signature.',
};

function gaxiosLikeError(
  status: number | undefined,
  code?: string,
  request: { url?: string | URL; data?: unknown } = {},
) {
  // Shaped like a GaxiosError: its message and config carry the request body,
  // which is the integrity token, plus the bearer header. Current gaxios puts a
  // URL object on config.url; older versions used a string.
  const config = {
    url: request.url,
    data: { integrityToken: TOKEN },
    headers: { Authorization: 'Bearer fake-access-token' },
  };
  return Object.assign(new Error(`Request failed ${TOKEN}`), {
    name: 'GaxiosError',
    status,
    code,
    response:
      status === undefined ? undefined : { status, data: request.data, config },
    config,
  });
}

describe('PlayIntegrityDecoder', () => {
  const saved: Record<string, string | undefined> = {};
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    __mocks.decodeIntegrityToken.mockReset();
    __mocks.GoogleAuth.mockClear();
    __mocks.playintegrity.mockClear();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    warn.mockRestore();
    error.mockRestore();
    jest.useRealTimers();
  });

  function configure(key: unknown = FAKE_KEY) {
    process.env.PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON =
      typeof key === 'string' ? key : JSON.stringify(key);
  }

  function loggedText(): string {
    return JSON.stringify([...warn.mock.calls, ...error.mock.calls]);
  }

  it('given no key > then "unconfigured", no Google client, no throw', async () => {
    const decoder = new PlayIntegrityDecoder();
    expect(decoder.isConfigured()).toBe(false);
    await expect(decoder.decode(TOKEN)).resolves.toEqual({
      ok: false,
      failure: 'unconfigured',
    });
    expect(__mocks.GoogleAuth).not.toHaveBeenCalled();
    expect(__mocks.decodeIntegrityToken).not.toHaveBeenCalled();
  });

  it('given a broken key > then "unconfigured" and the log names only the problem', async () => {
    configure(`{"private_key":"${FAKE_PRIVATE_KEY}",`);
    const decoder = new PlayIntegrityDecoder();
    await expect(decoder.decode(TOKEN)).resolves.toEqual({
      ok: false,
      failure: 'unconfigured',
    });
    expect(loggedText()).toContain('invalid_json');
    expect(loggedText()).not.toContain(FAKE_PRIVATE_KEY);
    expect(loggedText()).not.toContain(TOKEN);
  });

  it('given a key for another project > then "unconfigured" without echoing ids', async () => {
    configure();
    process.env.PLAY_INTEGRITY_GCP_PROJECT_ID = 'expected-project';
    const decoder = new PlayIntegrityDecoder();
    await expect(decoder.decode(TOKEN)).resolves.toMatchObject({
      failure: 'unconfigured',
    });
    expect(loggedText()).toContain('project_mismatch');
    expect(loggedText()).not.toMatch(/fake-project|expected-project/);
  });

  it('builds the Google client lazily — construction touches nothing', () => {
    configure();
    new PlayIntegrityDecoder();
    expect(__mocks.GoogleAuth).not.toHaveBeenCalled();
    expect(__mocks.playintegrity).not.toHaveBeenCalled();
  });

  it('given a key > then decodes via .v1 with the package, token body and timeout', async () => {
    configure();
    process.env.PLAY_INTEGRITY_DECODE_TIMEOUT_MS = '2500';
    const payload = { requestDetails: { nonce: 'n' } };
    __mocks.decodeIntegrityToken.mockResolvedValue({
      data: { tokenPayloadExternal: payload },
    });

    const decoder = new PlayIntegrityDecoder();
    const result = await decoder.decode(TOKEN);

    expect(result).toEqual({
      ok: true,
      payload,
      decodeMs: expect.any(Number),
    });
    expect(__mocks.GoogleAuth).toHaveBeenCalledWith({
      credentials: FAKE_KEY,
      scopes: ['https://www.googleapis.com/auth/playintegrity'],
    });
    expect(__mocks.playintegrity).toHaveBeenCalledWith({
      version: 'v1',
      auth: expect.any(__mocks.GoogleAuth),
    });
    expect(__mocks.decodeIntegrityToken).toHaveBeenCalledWith(
      {
        packageName: 'co.gogocash.app',
        requestBody: { integrityToken: TOKEN },
      },
      { timeout: 2500 },
    );
  });

  it('reuses one client across decodes', async () => {
    configure();
    __mocks.decodeIntegrityToken.mockResolvedValue({
      data: { tokenPayloadExternal: {} },
    });
    const decoder = new PlayIntegrityDecoder();
    await decoder.decode(TOKEN);
    await decoder.decode(TOKEN);
    expect(__mocks.GoogleAuth).toHaveBeenCalledTimes(1);
    expect(__mocks.playintegrity).toHaveBeenCalledTimes(1);
    expect(__mocks.decodeIntegrityToken).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a URL object', new URL(DECODE_URL)],
    ['a string URL', DECODE_URL],
  ])(
    'given HTTP 400 from the decode call (%s) > then "token_invalid"',
    async (_label, url) => {
      configure();
      __mocks.decodeIntegrityToken.mockRejectedValue(
        gaxiosLikeError(400, undefined, { url, data: DECODE_REFUSAL_BODY }),
      );
      const result = await new PlayIntegrityDecoder().decode(TOKEN);
      expect(result).toEqual({
        ok: false,
        failure: 'token_invalid',
        decodeMs: expect.any(Number),
      });
      expect(loggedText()).toContain('source=decode_call');
    },
  );

  it('given HTTP 400 with no request URL but the Google API refusal body > then "token_invalid"', async () => {
    configure();
    __mocks.decodeIntegrityToken.mockRejectedValue(
      gaxiosLikeError(400, undefined, { data: DECODE_REFUSAL_BODY }),
    );
    const result = await new PlayIntegrityDecoder().decode(TOKEN);
    expect(result).toMatchObject({ ok: false, failure: 'token_invalid' });
  });

  it.each([
    ['a URL object', new URL(OAUTH_TOKEN_URL)],
    ['a string URL', OAUTH_TOKEN_URL],
    ['no URL', undefined],
  ])(
    'given HTTP 400 from the OAuth token endpoint (%s) > then "unavailable": our credential, not the device',
    async (_label, url) => {
      configure();
      __mocks.decodeIntegrityToken.mockRejectedValue(
        gaxiosLikeError(400, undefined, { url, data: OAUTH_REFUSAL_BODY }),
      );
      const result = await new PlayIntegrityDecoder().decode(TOKEN);
      expect(result).toEqual({
        ok: false,
        failure: 'unavailable',
        decodeMs: expect.any(Number),
      });
      const text = loggedText();
      expect(text).toContain('source=token_endpoint');
      expect(text).not.toContain('invalid_grant');
      expect(text).not.toContain('Invalid JWT Signature');
    },
  );

  it('given HTTP 400 from the token endpoint URL even with a Google API body > then "unavailable"', async () => {
    configure();
    __mocks.decodeIntegrityToken.mockRejectedValue(
      gaxiosLikeError(400, undefined, {
        url: new URL(OAUTH_TOKEN_URL),
        data: DECODE_REFUSAL_BODY,
      }),
    );
    const result = await new PlayIntegrityDecoder().decode(TOKEN);
    expect(result).toMatchObject({ ok: false, failure: 'unavailable' });
  });

  it.each([
    ['no URL and no body', {}],
    ['another host', { url: new URL('https://example.invalid/x') }],
    ['an unparseable URL', { url: 'not a url' }],
  ])(
    'given HTTP 400 of unknown origin (%s) > then "unavailable"',
    async (_label, request) => {
      configure();
      __mocks.decodeIntegrityToken.mockRejectedValue(
        gaxiosLikeError(400, undefined, request),
      );
      const result = await new PlayIntegrityDecoder().decode(TOKEN);
      expect(result).toMatchObject({ ok: false, failure: 'unavailable' });
      expect(loggedText()).toContain('source=unknown');
    },
  );

  it.each([401, 403, 404, 429, 500, 502, 503])(
    'given HTTP %i > then "unavailable" (our credentials, quota or Google — not the device)',
    async (status) => {
      configure();
      __mocks.decodeIntegrityToken.mockRejectedValue(gaxiosLikeError(status));
      const result = await new PlayIntegrityDecoder().decode(TOKEN);
      expect(result).toMatchObject({ ok: false, failure: 'unavailable' });
    },
  );

  it.each([
    ['a gaxios timeout', gaxiosLikeError(undefined, 'TimeoutError')],
    ['a network reset', gaxiosLikeError(undefined, 'ECONNRESET')],
    ['a signing failure', new Error('error:1E08010C:DECODER routines')],
    ['a non-error rejection', 'boom'],
  ])('given %s > then "unavailable"', async (_label, failure) => {
    configure();
    __mocks.decodeIntegrityToken.mockRejectedValue(failure);
    const result = await new PlayIntegrityDecoder().decode(TOKEN);
    expect(result).toMatchObject({ ok: false, failure: 'unavailable' });
  });

  it('given a response without a payload > then "unavailable"', async () => {
    configure();
    __mocks.decodeIntegrityToken.mockResolvedValue({ data: {} });
    const result = await new PlayIntegrityDecoder().decode(TOKEN);
    expect(result).toMatchObject({ ok: false, failure: 'unavailable' });
  });

  it('given a call that never settles > then gives up at the deadline as "unavailable"', async () => {
    jest.useFakeTimers();
    configure();
    process.env.PLAY_INTEGRITY_DECODE_TIMEOUT_MS = '1000';
    __mocks.decodeIntegrityToken.mockReturnValue(new Promise(() => {}));
    const pending = new PlayIntegrityDecoder().decode(TOKEN);
    await jest.advanceTimersByTimeAsync(1_001);
    await expect(pending).resolves.toMatchObject({
      ok: false,
      failure: 'unavailable',
    });
  });

  it('never logs the token, the bearer header or the upstream error message', async () => {
    configure();
    __mocks.decodeIntegrityToken.mockRejectedValue(gaxiosLikeError(503));
    await new PlayIntegrityDecoder().decode(TOKEN);
    const text = loggedText();
    expect(text).toContain('503');
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain('fake-access-token');
    expect(text).not.toContain('Request failed');
  });
});
