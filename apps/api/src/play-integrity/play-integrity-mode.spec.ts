import {
  PLAY_INTEGRITY_DEFAULT_CERT_DIGESTS,
  describePlayIntegrityBlockSignals,
  describePlayIntegrityMode,
  playIntegrityBlockSignals,
  describePlayIntegrityCertDigests,
  playIntegrityCertDigests,
  playIntegrityCloudProjectNumber,
  playIntegrityDecodeTimeoutMs,
  playIntegrityDecoderAlarm,
  resolvePlayIntegrityMode,
} from './play-integrity-mode';

/** Obviously fake; shaped like a key file so the decoder counts it configured. */
const FAKE_SERVICE_ACCOUNT = JSON.stringify({
  type: 'service_account',
  project_id: 'fake-project',
  client_email: 'fake@fake-project.iam.gserviceaccount.com',
  private_key: 'not-a-real-key',
});

describe('resolvePlayIntegrityMode', () => {
  it.each([
    [undefined, 'off'],
    ['', 'off'],
    ['   ', 'off'],
    ['off', 'off'],
    ['OFF', 'off'],
    ['shadow', 'shadow'],
    [' Shadow ', 'shadow'],
    ['enforce', 'enforce'],
    ['ENFORCE', 'enforce'],
    ['require', 'require'],
  ])('given %p > then the mode is %s', (raw, expected) => {
    // `raw ?? ''` keeps the injected value authoritative (see the describe
    // line below): passing undefined would read ambient process.env instead.
    expect(resolvePlayIntegrityMode(raw ?? '')).toBe(expected);
  });

  it.each(['enfroce', 'true', '1', 'on', 'block'])(
    'given the unrecognized value %p > then it verifies in shadow and never blocks',
    (raw) => {
      expect(resolvePlayIntegrityMode(raw)).toBe('shadow');
    },
  );

  it('given no argument > then it reads PLAY_INTEGRITY_MODE per call', () => {
    const previous = process.env.PLAY_INTEGRITY_MODE;
    try {
      process.env.PLAY_INTEGRITY_MODE = 'enforce';
      expect(resolvePlayIntegrityMode()).toBe('enforce');
      delete process.env.PLAY_INTEGRITY_MODE;
      expect(resolvePlayIntegrityMode()).toBe('off');
    } finally {
      if (previous === undefined) delete process.env.PLAY_INTEGRITY_MODE;
      else process.env.PLAY_INTEGRITY_MODE = previous;
    }
  });
});

describe('describePlayIntegrityMode', () => {
  it.each([
    [{}, 'play-integrity mode=off config=unset decoder=unconfigured'],
    [
      { PLAY_INTEGRITY_MODE: '' },
      'play-integrity mode=off config=empty decoder=unconfigured',
    ],
    [
      { PLAY_INTEGRITY_MODE: 'off' },
      'play-integrity mode=off config=known decoder=unconfigured',
    ],
    [
      {
        PLAY_INTEGRITY_MODE: 'shadow',
        PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON: FAKE_SERVICE_ACCOUNT,
      },
      'play-integrity mode=shadow config=known decoder=configured',
    ],
    [
      { PLAY_INTEGRITY_MODE: 'require' },
      'play-integrity mode=require config=known decoder=unconfigured',
    ],
  ])('given %p > then prints %p', (env, expected) => {
    expect(describePlayIntegrityMode(env as NodeJS.ProcessEnv)).toBe(expected);
  });

  it('given an unrecognized mode > then reports shadow and never echoes the raw value', () => {
    const line = describePlayIntegrityMode({
      PLAY_INTEGRITY_MODE: 'enforce-please-secret-typo',
    } as NodeJS.ProcessEnv);
    expect(line).toBe(
      'play-integrity mode=shadow config=unrecognized decoder=unconfigured',
    );
    expect(line).not.toContain('secret');
  });

  it('given a service account > then never echoes any of its content', () => {
    const line = describePlayIntegrityMode({
      PLAY_INTEGRITY_MODE: 'enforce',
      PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON: FAKE_SERVICE_ACCOUNT,
    } as NodeJS.ProcessEnv);
    expect(line).not.toMatch(/fake|not-a-real-key|iam/);
    expect(line).not.toContain('\n');
  });

  it('given an injected env > then ignores ambient process.env', () => {
    const previous = process.env.PLAY_INTEGRITY_MODE;
    try {
      process.env.PLAY_INTEGRITY_MODE = 'enforce';
      expect(describePlayIntegrityMode({} as NodeJS.ProcessEnv)).toBe(
        'play-integrity mode=off config=unset decoder=unconfigured',
      );
    } finally {
      if (previous === undefined) delete process.env.PLAY_INTEGRITY_MODE;
      else process.env.PLAY_INTEGRITY_MODE = previous;
    }
  });
});

describe('playIntegrityDecoderAlarm', () => {
  it.each(['enforce', 'require'])(
    'given %s with no decoder > then raises an alarm line without values',
    (mode) => {
      const alarm = playIntegrityDecoderAlarm({
        PLAY_INTEGRITY_MODE: mode,
      } as NodeJS.ProcessEnv);
      expect(alarm).toEqual(expect.stringContaining(`mode=${mode}`));
      expect(alarm).not.toContain('\n');
    },
  );

  it.each([
    {},
    { PLAY_INTEGRITY_MODE: 'shadow' },
    { PLAY_INTEGRITY_MODE: 'off' },
  ])(
    'given %p > then no alarm (shadow never blocks, off never verifies)',
    (env) => {
      expect(
        playIntegrityDecoderAlarm(env as NodeJS.ProcessEnv),
      ).toBeUndefined();
    },
  );

  it('given enforce with a configured decoder > then no alarm', () => {
    expect(
      playIntegrityDecoderAlarm({
        PLAY_INTEGRITY_MODE: 'enforce',
        PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON: FAKE_SERVICE_ACCOUNT,
      } as NodeJS.ProcessEnv),
    ).toBeUndefined();
  });
});

describe('playIntegrityBlockSignals', () => {
  it('given unset > then blocks on no risk signal', () => {
    expect([...playIntegrityBlockSignals('').signals]).toEqual([]);
  });

  it('given a list > then keeps the recognized names and counts the rest', () => {
    const parsed = playIntegrityBlockSignals(
      ' play_protect_high_risk, APP_ACCESS_CONTROLLING ,NOT_A_SIGNAL,,',
    );
    expect([...parsed.signals].sort()).toEqual([
      'APP_ACCESS_CONTROLLING',
      'PLAY_PROTECT_HIGH_RISK',
    ]);
    expect(parsed.unrecognized).toBe(1);
  });

  it.each(['APP_ACCESS_OVERLAYS', 'STRONG_INTEGRITY_MISSING'])(
    'given the record-only signal %s > then it is refused as a blocker',
    (name) => {
      const parsed = playIntegrityBlockSignals(name);
      expect(parsed.signals.size).toBe(0);
      expect(parsed.unrecognized).toBe(1);
    },
  );

  it('describes the parsed list without echoing unrecognized input', () => {
    expect(
      describePlayIntegrityBlockSignals({
        PLAY_INTEGRITY_BLOCK_SIGNALS:
          'DEVICE_ACTIVITY_HIGH,PLAY_PROTECT_HIGH_RISK,secret-junk',
      } as NodeJS.ProcessEnv),
    ).toBe(
      'play-integrity block-signals=DEVICE_ACTIVITY_HIGH,PLAY_PROTECT_HIGH_RISK unrecognized=1',
    );
    expect(describePlayIntegrityBlockSignals({} as NodeJS.ProcessEnv)).toBe(
      'play-integrity block-signals=none unrecognized=0',
    );
  });
});

describe('playIntegrityCertDigests', () => {
  it('given unset > then trusts only the Play App Signing certificate', () => {
    expect(playIntegrityCertDigests('')).toEqual([
      ...PLAY_INTEGRITY_DEFAULT_CERT_DIGESTS,
    ]);
    expect(PLAY_INTEGRITY_DEFAULT_CERT_DIGESTS).toEqual([
      'UO3hdXp6LjuvotRfjTEuEkdChOWNPWkQnOZuJisJQ8k',
    ]);
  });

  const PLAY_SIGNING_HEX =
    '50:ED:E1:75:7A:7A:2E:3B:AF:A2:D4:5F:8D:31:2E:12:47:42:84:E5:8D:3D:69:10:9C:E6:6E:26:2B:09:43:C9';
  const PLAY_SIGNING_B64URL = 'UO3hdXp6LjuvotRfjTEuEkdChOWNPWkQnOZuJisJQ8k';
  const OTHER_HEX = 'ab'.repeat(32);
  const OTHER_B64URL = Buffer.from(OTHER_HEX, 'hex').toString('base64url');

  it.each([
    [
      'colon-separated hex, as Play Console and keytool print it',
      PLAY_SIGNING_HEX,
    ],
    ['bare hex', PLAY_SIGNING_HEX.replace(/:/g, '').toLowerCase()],
    ['unpadded base64url', PLAY_SIGNING_B64URL],
    [
      'padded standard base64',
      Buffer.from(PLAY_SIGNING_HEX.replace(/:/g, ''), 'hex').toString('base64'),
    ],
  ])('given %s > then it is normalized to base64url', (_label, raw) => {
    expect(playIntegrityCertDigests(raw)).toEqual([PLAY_SIGNING_B64URL]);
  });

  it('given a comma list > then every valid entry is kept, trimmed', () => {
    expect(
      playIntegrityCertDigests(` ${PLAY_SIGNING_HEX} , ${OTHER_B64URL}=,`),
    ).toEqual([PLAY_SIGNING_B64URL, OTHER_B64URL]);
  });

  it('given invalid entries mixed with valid ones > then only the valid ones are used', () => {
    expect(playIntegrityCertDigests(`AAAA,${OTHER_HEX},not-a-digest`)).toEqual([
      OTHER_B64URL,
    ]);
  });

  it('given only invalid entries > then it falls back to the Play App Signing default', () => {
    expect(playIntegrityCertDigests('AAAA, BBBB=, 50:ED')).toEqual([
      ...PLAY_INTEGRITY_DEFAULT_CERT_DIGESTS,
    ]);
  });
});

describe('describePlayIntegrityCertDigests', () => {
  it('given unset > then reports the default source', () => {
    expect(describePlayIntegrityCertDigests({})).toBe(
      'play-integrity cert-digests=1 invalid=0 source=default',
    );
  });

  it('given env entries > then counts valid and invalid without echoing them', () => {
    const line = describePlayIntegrityCertDigests({
      PLAY_INTEGRITY_CERT_SHA256: `${'ab'.repeat(32)},AAAA`,
    });
    expect(line).toBe('play-integrity cert-digests=1 invalid=1 source=env');
    expect(line).not.toContain('abab');
    expect(line).not.toContain('AAAA');
  });

  it('given only invalid env entries > then reports the fallback to the default', () => {
    expect(
      describePlayIntegrityCertDigests({ PLAY_INTEGRITY_CERT_SHA256: 'AAAA' }),
    ).toBe('play-integrity cert-digests=1 invalid=1 source=default');
  });
});

describe('playIntegrityCloudProjectNumber', () => {
  it.each([
    [undefined, undefined],
    ['', undefined],
    ['12345', '12345'],
    [' 12345 ', '12345'],
    ['123-45', undefined],
    ['gogocash', undefined],
  ])('given %p > then %p', (raw, expected) => {
    expect(playIntegrityCloudProjectNumber(raw ?? '')).toBe(expected);
  });
});

describe('playIntegrityDecodeTimeoutMs', () => {
  it.each([
    [undefined, 5000],
    ['', 5000],
    ['abc', 5000],
    ['2500', 2500],
    ['10', 1000],
    ['999999', 15000],
    ['-5', 1000],
  ])('given %p > then %p ms', (raw, expected) => {
    expect(playIntegrityDecodeTimeoutMs(raw ?? '')).toBe(expected);
  });
});
