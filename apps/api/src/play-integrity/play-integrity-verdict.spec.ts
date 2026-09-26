import {
  PLAY_INTEGRITY_PACKAGE_NAME,
  evaluatePlayIntegrityVerdict,
  selectPlayIntegrityRemediation,
  type PlayIntegrityExpected,
  type PlayIntegrityRiskSignal,
} from './play-integrity-verdict';

// Obviously fake values throughout: a 43-char base64url nonce, and a digest
// that is NOT the production signing certificate.
const NONCE = 'A'.repeat(42) + 'Q';
const CERT = 'ZmFrZS1jZXJ0aWZpY2F0ZS1kaWdlc3QtZm9yLXRlc3Rz';
const NOW = new Date('2026-09-26T10:00:00.000Z');
const ISSUED = new Date(NOW.getTime() - 30_000);

function expected(
  overrides: Partial<PlayIntegrityExpected> = {},
): PlayIntegrityExpected {
  return {
    packageName: PLAY_INTEGRITY_PACKAGE_NAME,
    nonce: NONCE,
    challengeCreatedAt: ISSUED,
    now: NOW,
    certDigests: [CERT],
    ...overrides,
  };
}

type Payload = Record<string, Record<string, unknown> | undefined>;

/** A verdict that passes every hard check and raises no risk signal. */
function goodPayload(): Payload {
  return {
    requestDetails: {
      requestPackageName: PLAY_INTEGRITY_PACKAGE_NAME,
      nonce: NONCE,
      // int64 is a JSON STRING in the real response.
      timestampMillis: String(NOW.getTime() - 5_000),
    },
    appIntegrity: {
      appRecognitionVerdict: 'PLAY_RECOGNIZED',
      packageName: PLAY_INTEGRITY_PACKAGE_NAME,
      certificateSha256Digest: [CERT],
      versionCode: '91',
    },
    deviceIntegrity: {
      deviceRecognitionVerdict: [
        'MEETS_BASIC_INTEGRITY',
        'MEETS_DEVICE_INTEGRITY',
        'MEETS_STRONG_INTEGRITY',
      ],
      deviceAttributes: { sdkVersion: 34 },
      recentDeviceActivity: { deviceActivityLevel: 'LEVEL_1' },
    },
    accountDetails: { appLicensingVerdict: 'LICENSED' },
    environmentDetails: {
      playProtectVerdict: 'NO_ISSUES',
      appAccessRiskVerdict: { appsDetected: ['KNOWN_INSTALLED'] },
    },
  };
}

function withField(
  section: string,
  field: string,
  value: unknown,
  base: Payload = goodPayload(),
): Payload {
  return { ...base, [section]: { ...(base[section] ?? {}), [field]: value } };
}

function evaluate(
  payload: unknown,
  overrides?: Partial<PlayIntegrityExpected>,
) {
  return evaluatePlayIntegrityVerdict(payload, expected(overrides));
}

describe('evaluatePlayIntegrityVerdict', () => {
  it('given a clean verdict > then no reasons, no risk signals, full signal record', () => {
    const result = evaluate(goodPayload());
    expect(result.reasons).toEqual([]);
    expect(result.riskSignals).toEqual([]);
    expect(result.remediations).toEqual({});
    expect(result.signals).toEqual({
      app_recognition: 'PLAY_RECOGNIZED',
      app_version_code: '91',
      cert_match: true,
      device_labels: [
        'MEETS_BASIC_INTEGRITY',
        'MEETS_DEVICE_INTEGRITY',
        'MEETS_STRONG_INTEGRITY',
      ],
      device_activity_level: 'LEVEL_1',
      sdk_version: 34,
      licensing: 'LICENSED',
      play_protect: 'NO_ISSUES',
      apps_detected: ['KNOWN_INSTALLED'],
      location_spoofing: [],
      is_testing_response: undefined,
    });
  });

  it.each([undefined, null, 'a string', 42, [], {}])(
    'given the non-verdict %p > then fails closed without throwing',
    (payload) => {
      const result = evaluate(payload);
      expect(result.reasons).toEqual(
        expect.arrayContaining([
          'NONCE_MISMATCH',
          'TIMESTAMP_OUT_OF_WINDOW',
          'APP_NOT_PLAY_RECOGNIZED',
          'DEVICE_INTEGRITY_MISSING',
        ]),
      );
      expect(result.riskSignals).toContain('LICENSING_UNEVALUATED');
    },
  );

  describe('nonce', () => {
    it('given a different nonce > then NONCE_MISMATCH', () => {
      const result = evaluate(
        withField('requestDetails', 'nonce', 'B'.repeat(43)),
      );
      expect(result.reasons).toEqual(['NONCE_MISMATCH']);
    });

    it('given no nonce > then NONCE_MISMATCH', () => {
      const result = evaluate(withField('requestDetails', 'nonce', undefined));
      expect(result.reasons).toEqual(['NONCE_MISMATCH']);
    });

    it('given the same nonce with base64 padding on either side > then it matches', () => {
      expect(
        evaluate(withField('requestDetails', 'nonce', `${NONCE}=`)).reasons,
      ).toEqual([]);
      expect(evaluate(goodPayload(), { nonce: `${NONCE}=` }).reasons).toEqual(
        [],
      );
    });

    it('given an empty expected nonce > then never matches an empty verdict nonce', () => {
      const result = evaluate(withField('requestDetails', 'nonce', ''), {
        nonce: '',
      });
      expect(result.reasons).toContain('NONCE_MISMATCH');
    });
  });

  describe('package', () => {
    it('given another package in appIntegrity > then PACKAGE_MISMATCH', () => {
      const result = evaluate(
        withField('appIntegrity', 'packageName', 'com.example.clone'),
      );
      expect(result.reasons).toEqual(['PACKAGE_MISMATCH']);
    });

    it('given only requestPackageName differs > then it is not trusted to decide anything', () => {
      // Google: requestPackageName can be spoofed; appIntegrity is what counts.
      const result = evaluate(
        withField('requestDetails', 'requestPackageName', 'com.example.clone'),
      );
      expect(result.reasons).toEqual([]);
    });

    it('given PLAY_RECOGNIZED but no packageName > then PACKAGE_MISMATCH', () => {
      const result = evaluate(
        withField('appIntegrity', 'packageName', undefined),
      );
      expect(result.reasons).toEqual(['PACKAGE_MISMATCH']);
    });

    it('given UNEVALUATED with no packageName/digests > then APP_NOT_PLAY_RECOGNIZED alone covers it', () => {
      const result = evaluate({
        ...goodPayload(),
        appIntegrity: { appRecognitionVerdict: 'UNEVALUATED' },
      });
      expect(result.reasons).toEqual(['APP_NOT_PLAY_RECOGNIZED']);
      expect(result.signals.cert_match).toBeUndefined();
    });
  });

  describe('timestamp', () => {
    const at = (ms: number | string) =>
      evaluate(withField('requestDetails', 'timestampMillis', ms));

    it('given a millisecond string inside the window > then passes', () => {
      expect(at(String(NOW.getTime() - 1_000)).reasons).toEqual([]);
    });

    it('given a number instead of a string > then still parsed', () => {
      expect(at(NOW.getTime() - 1_000).reasons).toEqual([]);
    });

    it('given a 10-digit value > then it is read as SECONDS (doc inconsistency)', () => {
      const seconds = String(Math.floor((NOW.getTime() - 5_000) / 1000));
      expect(seconds).toHaveLength(10);
      expect(at(seconds).reasons).toEqual([]);
    });

    it('given a seconds value outside the window > then out of window', () => {
      const seconds = String(Math.floor((NOW.getTime() - 3_600_000) / 1000));
      expect(at(seconds).reasons).toEqual(['TIMESTAMP_OUT_OF_WINDOW']);
    });

    it('given a time before the challenge minus 60s skew > then out of window', () => {
      expect(at(String(ISSUED.getTime() - 61_000)).reasons).toEqual([
        'TIMESTAMP_OUT_OF_WINDOW',
      ]);
      expect(at(String(ISSUED.getTime() - 59_000)).reasons).toEqual([]);
    });

    it('given a time more than 60s in the future > then out of window', () => {
      expect(at(String(NOW.getTime() + 61_000)).reasons).toEqual([
        'TIMESTAMP_OUT_OF_WINDOW',
      ]);
      expect(at(String(NOW.getTime() + 59_000)).reasons).toEqual([]);
    });

    it('given a stale time older than now - 6 min > then out of window even for an old challenge', () => {
      const oldIssue = new Date(NOW.getTime() - 20 * 60_000);
      const result = evaluate(
        withField(
          'requestDetails',
          'timestampMillis',
          String(NOW.getTime() - 6 * 60_000 - 1_000),
        ),
        { challengeCreatedAt: oldIssue },
      );
      expect(result.reasons).toEqual(['TIMESTAMP_OUT_OF_WINDOW']);
    });

    it.each(['', 'abc', '12.5', '-1000', null, {}])(
      'given the unparseable timestamp %p > then out of window',
      (value) => {
        expect(at(value as string).reasons).toEqual([
          'TIMESTAMP_OUT_OF_WINDOW',
        ]);
      },
    );
  });

  describe('app recognition', () => {
    it('given UNRECOGNIZED_VERSION > then APP_NOT_PLAY_RECOGNIZED with GET_LICENSED', () => {
      const result = evaluate(
        withField(
          'appIntegrity',
          'appRecognitionVerdict',
          'UNRECOGNIZED_VERSION',
        ),
      );
      expect(result.reasons).toEqual(['APP_NOT_PLAY_RECOGNIZED']);
      expect(result.remediations.APP_NOT_PLAY_RECOGNIZED).toBe('GET_LICENSED');
    });

    it.each(['UNEVALUATED', 'UNKNOWN', 'SOMETHING_NEW', ''])(
      'given %p > then APP_NOT_PLAY_RECOGNIZED with no dialog',
      (verdict) => {
        const result = evaluate(
          withField('appIntegrity', 'appRecognitionVerdict', verdict),
        );
        expect(result.reasons).toContain('APP_NOT_PLAY_RECOGNIZED');
        expect(result.remediations.APP_NOT_PLAY_RECOGNIZED).toBeUndefined();
      },
    );

    it('given no appIntegrity at all > then APP_NOT_PLAY_RECOGNIZED and no cert check', () => {
      const result = evaluate({ ...goodPayload(), appIntegrity: undefined });
      expect(result.reasons).toEqual(['APP_NOT_PLAY_RECOGNIZED']);
      expect(result.signals.cert_match).toBeUndefined();
    });

    it('records an unknown recognition value verbatim, bounded to 64 chars', () => {
      const result = evaluate(
        withField('appIntegrity', 'appRecognitionVerdict', 'X'.repeat(200)),
      );
      expect(result.signals.app_recognition).toBe('X'.repeat(64));
    });
  });

  describe('certificate', () => {
    it('given a digest outside the trusted set > then CERT_MISMATCH', () => {
      const result = evaluate(
        withField('appIntegrity', 'certificateSha256Digest', ['b3RoZXI']),
      );
      expect(result.reasons).toEqual(['CERT_MISMATCH']);
      expect(result.signals.cert_match).toBe(false);
      expect(result.remediations.CERT_MISMATCH).toBeUndefined();
    });

    it('given any one trusted digest among several > then matches', () => {
      const result = evaluate(
        withField('appIntegrity', 'certificateSha256Digest', ['b3RoZXI', CERT]),
      );
      expect(result.reasons).toEqual([]);
    });

    it('given padding on either side > then compares after stripping it', () => {
      expect(
        evaluate(
          withField('appIntegrity', 'certificateSha256Digest', [`${CERT}=`]),
        ).reasons,
      ).toEqual([]);
      expect(
        evaluate(goodPayload(), { certDigests: [`${CERT}=`] }).reasons,
      ).toEqual([]);
    });

    it('given PLAY_RECOGNIZED but no digests > then CERT_MISMATCH', () => {
      const result = evaluate(
        withField('appIntegrity', 'certificateSha256Digest', undefined),
      );
      expect(result.reasons).toEqual(['CERT_MISMATCH']);
    });

    it('never records the digest values themselves', () => {
      const result = evaluate(goodPayload());
      expect(JSON.stringify(result)).not.toContain(CERT);
    });
  });

  describe('licensing', () => {
    it('given UNLICENSED > then APP_UNLICENSED with GET_LICENSED', () => {
      const result = evaluate(
        withField('accountDetails', 'appLicensingVerdict', 'UNLICENSED'),
      );
      expect(result.reasons).toEqual(['APP_UNLICENSED']);
      expect(result.remediations.APP_UNLICENSED).toBe('GET_LICENSED');
      expect(result.riskSignals).toEqual([]);
    });

    it.each(['UNEVALUATED', 'UNKNOWN', 'BRAND_NEW_VALUE', undefined])(
      'given %p > then only the LICENSING_UNEVALUATED risk signal',
      (verdict) => {
        const result = evaluate(
          withField('accountDetails', 'appLicensingVerdict', verdict),
        );
        expect(result.reasons).toEqual([]);
        expect(result.riskSignals).toEqual(['LICENSING_UNEVALUATED']);
      },
    );
  });

  describe('device integrity', () => {
    const labels = (value: unknown) =>
      evaluate(withField('deviceIntegrity', 'deviceRecognitionVerdict', value));

    it('given MEETS_BASIC_INTEGRITY alone > then DEVICE_INTEGRITY_MISSING with GET_INTEGRITY', () => {
      const result = labels(['MEETS_BASIC_INTEGRITY']);
      expect(result.reasons).toEqual(['DEVICE_INTEGRITY_MISSING']);
      expect(result.remediations.DEVICE_INTEGRITY_MISSING).toBe(
        'GET_INTEGRITY',
      );
    });

    it('given MEETS_VIRTUAL_INTEGRITY (an emulator) > then it never passes', () => {
      const result = labels(['MEETS_VIRTUAL_INTEGRITY']);
      expect(result.reasons).toEqual(['DEVICE_INTEGRITY_MISSING']);
    });

    it.each([undefined, [], ['UNKNOWN'], 'MEETS_DEVICE_INTEGRITY', [42]])(
      'given %p > then DEVICE_INTEGRITY_MISSING',
      (value) => {
        expect(labels(value).reasons).toEqual(['DEVICE_INTEGRITY_MISSING']);
      },
    );

    it('given device integrity without strong > then only the record-only STRONG_INTEGRITY_MISSING', () => {
      const result = labels([
        'MEETS_BASIC_INTEGRITY',
        'MEETS_DEVICE_INTEGRITY',
      ]);
      expect(result.reasons).toEqual([]);
      expect(result.riskSignals).toEqual(['STRONG_INTEGRITY_MISSING']);
    });

    it('bounds the recorded label array to 16 entries of 64 chars', () => {
      const many = Array.from({ length: 40 }, (_, i) => `LABEL_${i}`);
      const result = labels([...many, 'MEETS_DEVICE_INTEGRITY']);
      expect(result.signals.device_labels).toHaveLength(16);
    });
  });

  describe('testing responses', () => {
    it('given isTestingResponse true > then TESTING_RESPONSE, recorded', () => {
      const result = evaluate({
        ...goodPayload(),
        testingDetails: { isTestingResponse: true },
      });
      expect(result.reasons).toEqual(['TESTING_RESPONSE']);
      expect(result.signals.is_testing_response).toBe(true);
      expect(result.remediations.TESTING_RESPONSE).toBeUndefined();
    });

    it('given isTestingResponse false or a truthy non-boolean > then not a testing response', () => {
      expect(
        evaluate({
          ...goodPayload(),
          testingDetails: { isTestingResponse: false },
        }).reasons,
      ).toEqual([]);
      expect(
        evaluate({
          ...goodPayload(),
          testingDetails: { isTestingResponse: 'true' },
        }).reasons,
      ).toEqual([]);
    });
  });

  describe('environment (opt-in) signals', () => {
    it('given no environmentDetails at all > then no Play Protect or app-access signal', () => {
      const result = evaluate({
        ...goodPayload(),
        environmentDetails: undefined,
      });
      expect(result.reasons).toEqual([]);
      expect(result.riskSignals).toEqual([]);
      expect(result.signals.play_protect).toBeUndefined();
      expect(result.signals.apps_detected).toEqual([]);
    });

    it.each([
      ['HIGH_RISK', 'PLAY_PROTECT_HIGH_RISK', 'GET_STRONG_INTEGRITY'],
      ['MEDIUM_RISK', 'PLAY_PROTECT_MEDIUM_RISK', 'GET_STRONG_INTEGRITY'],
      ['POSSIBLE_RISK', 'PLAY_PROTECT_OFF', 'GET_STRONG_INTEGRITY'],
      ['NO_DATA', 'PLAY_PROTECT_NO_DATA', undefined],
      ['UNEVALUATED', 'PLAY_PROTECT_UNEVALUATED', undefined],
      [
        'PLAY_PROTECT_VERDICT_UNSPECIFIED',
        'PLAY_PROTECT_UNEVALUATED',
        undefined,
      ],
      ['SOMETHING_NEW', 'PLAY_PROTECT_UNEVALUATED', undefined],
    ])(
      'given playProtectVerdict %s > then %s (remediation %p)',
      (verdict, signal, remediation) => {
        const result = evaluate(
          withField('environmentDetails', 'playProtectVerdict', verdict),
        );
        expect(result.reasons).toEqual([]);
        expect(result.riskSignals).toEqual([signal]);
        expect(result.remediations[signal as PlayIntegrityRiskSignal]).toBe(
          remediation,
        );
        expect(result.signals.play_protect).toBe(verdict);
      },
    );

    it('given environmentDetails without a playProtectVerdict > then no Play Protect signal', () => {
      const result = evaluate(
        withField('environmentDetails', 'playProtectVerdict', undefined),
      );
      expect(result.riskSignals).toEqual([]);
    });

    const apps = (appsDetected: unknown) =>
      evaluate(
        withField('environmentDetails', 'appAccessRiskVerdict', {
          appsDetected,
        }),
      );

    it('given only UNKNOWN_CONTROLLING > then APP_ACCESS_CONTROLLING with CLOSE_UNKNOWN_ACCESS_RISK', () => {
      const result = apps(['UNKNOWN_CONTROLLING']);
      expect(result.riskSignals).toEqual(['APP_ACCESS_CONTROLLING']);
      expect(result.remediations.APP_ACCESS_CONTROLLING).toBe(
        'CLOSE_UNKNOWN_ACCESS_RISK',
      );
    });

    it('given KNOWN_CONTROLLING > then CLOSE_ALL_ACCESS_RISK', () => {
      const result = apps(['KNOWN_CONTROLLING', 'UNKNOWN_CONTROLLING']);
      expect(result.riskSignals).toEqual(['APP_ACCESS_CONTROLLING']);
      expect(result.remediations.APP_ACCESS_CONTROLLING).toBe(
        'CLOSE_ALL_ACCESS_RISK',
      );
    });

    it('given capturing apps > then APP_ACCESS_CAPTURING with the same rule', () => {
      expect(
        apps(['UNKNOWN_CAPTURING']).remediations.APP_ACCESS_CAPTURING,
      ).toBe('CLOSE_UNKNOWN_ACCESS_RISK');
      expect(apps(['KNOWN_CAPTURING']).remediations.APP_ACCESS_CAPTURING).toBe(
        'CLOSE_ALL_ACCESS_RISK',
      );
    });

    it('given overlays > then the record-only APP_ACCESS_OVERLAYS with no dialog', () => {
      const result = apps(['UNKNOWN_OVERLAYS', 'KNOWN_INSTALLED']);
      expect(result.riskSignals).toEqual(['APP_ACCESS_OVERLAYS']);
      expect(result.remediations.APP_ACCESS_OVERLAYS).toBeUndefined();
      expect(result.signals.apps_detected).toEqual([
        'UNKNOWN_OVERLAYS',
        'KNOWN_INSTALLED',
      ]);
    });

    it('given an empty appAccessRiskVerdict (not evaluated) > then no signal', () => {
      const result = evaluate(
        withField('environmentDetails', 'appAccessRiskVerdict', {}),
      );
      expect(result.riskSignals).toEqual([]);
    });

    it('records location spoofing verdicts without acting on them', () => {
      const result = evaluate(
        withField('environmentDetails', 'locationSpoofingRiskVerdict', [
          'HIGH_RISK_DEVICE',
        ]),
      );
      expect(result.riskSignals).toEqual([]);
      expect(result.signals.location_spoofing).toEqual(['HIGH_RISK_DEVICE']);
    });

    it.each([
      ['LEVEL_4', ['DEVICE_ACTIVITY_HIGH']],
      ['LEVEL_3', ['DEVICE_ACTIVITY_ELEVATED']],
      ['LEVEL_2', []],
      ['UNEVALUATED', []],
      ['DEVICE_ACTIVITY_LEVEL_UNSPECIFIED', []],
    ])('given device activity %s > then %p', (level, signals) => {
      const result = evaluate(
        withField('deviceIntegrity', 'recentDeviceActivity', {
          deviceActivityLevel: level,
        }),
      );
      expect(result.riskSignals).toEqual(signals);
      expect(result.signals.device_activity_level).toBe(level);
    });
  });

  it('ignores unknown fields Google may add', () => {
    const result = evaluate({
      ...goodPayload(),
      brandNewSection: { anything: true },
      deviceIntegrity: {
        ...goodPayload().deviceIntegrity,
        deviceRecall: { values: { bitFirst: true } },
        legacyDeviceRecognitionVerdict: ['MEETS_DEVICE_INTEGRITY'],
      },
    });
    expect(result.reasons).toEqual([]);
    expect(JSON.stringify(result.signals)).not.toContain('bitFirst');
  });

  it('reports every hard reason at once, in a stable order', () => {
    const result = evaluate({
      requestDetails: { nonce: 'wrong', timestampMillis: '0' },
      appIntegrity: {
        appRecognitionVerdict: 'PLAY_RECOGNIZED',
        packageName: 'com.example.clone',
        certificateSha256Digest: ['b3RoZXI'],
      },
      deviceIntegrity: { deviceRecognitionVerdict: ['MEETS_BASIC_INTEGRITY'] },
      accountDetails: { appLicensingVerdict: 'UNLICENSED' },
      testingDetails: { isTestingResponse: true },
    });
    expect(result.reasons).toEqual([
      'NONCE_MISMATCH',
      'PACKAGE_MISMATCH',
      'TIMESTAMP_OUT_OF_WINDOW',
      'CERT_MISMATCH',
      'APP_UNLICENSED',
      'DEVICE_INTEGRITY_MISSING',
      'TESTING_RESPONSE',
    ]);
  });
});

describe('selectPlayIntegrityRemediation', () => {
  const none = new Set<PlayIntegrityRiskSignal>();

  it('given no remediable finding > then no dialog', () => {
    expect(
      selectPlayIntegrityRemediation(
        {
          reasons: ['NONCE_MISMATCH', 'CERT_MISMATCH', 'TESTING_RESPONSE'],
          riskSignals: [],
          remediations: {},
        },
        none,
      ),
    ).toBeUndefined();
  });

  it('given several hard reasons > then GET_LICENSED beats GET_INTEGRITY', () => {
    expect(
      selectPlayIntegrityRemediation(
        {
          reasons: ['DEVICE_INTEGRITY_MISSING', 'APP_UNLICENSED'],
          riskSignals: [],
          remediations: {
            DEVICE_INTEGRITY_MISSING: 'GET_INTEGRITY',
            APP_UNLICENSED: 'GET_LICENSED',
          },
        },
        none,
      ),
    ).toBe('GET_LICENSED');
  });

  it('given a hard remediation and a blocking risk remediation > then the hard one wins', () => {
    expect(
      selectPlayIntegrityRemediation(
        {
          reasons: ['DEVICE_INTEGRITY_MISSING'],
          riskSignals: ['APP_ACCESS_CONTROLLING'],
          remediations: {
            DEVICE_INTEGRITY_MISSING: 'GET_INTEGRITY',
            APP_ACCESS_CONTROLLING: 'CLOSE_ALL_ACCESS_RISK',
          },
        },
        new Set<PlayIntegrityRiskSignal>(['APP_ACCESS_CONTROLLING']),
      ),
    ).toBe('GET_INTEGRITY');
  });

  it('given only risk signals > then only a BLOCKING one may pick the dialog', () => {
    const evaluation = {
      reasons: [],
      riskSignals: [
        'PLAY_PROTECT_HIGH_RISK',
        'APP_ACCESS_CAPTURING',
      ] as PlayIntegrityRiskSignal[],
      remediations: {
        PLAY_PROTECT_HIGH_RISK: 'GET_STRONG_INTEGRITY' as const,
        APP_ACCESS_CAPTURING: 'CLOSE_UNKNOWN_ACCESS_RISK' as const,
      },
    };
    expect(selectPlayIntegrityRemediation(evaluation, none)).toBeUndefined();
    expect(
      selectPlayIntegrityRemediation(
        evaluation,
        new Set<PlayIntegrityRiskSignal>(['PLAY_PROTECT_HIGH_RISK']),
      ),
    ).toBe('GET_STRONG_INTEGRITY');
    expect(
      selectPlayIntegrityRemediation(
        evaluation,
        new Set<PlayIntegrityRiskSignal>([
          'PLAY_PROTECT_HIGH_RISK',
          'APP_ACCESS_CAPTURING',
        ]),
      ),
    ).toBe('CLOSE_UNKNOWN_ACCESS_RISK');
  });

  it('given both access-risk dialogs are needed > then CLOSE_ALL covers both', () => {
    expect(
      selectPlayIntegrityRemediation(
        {
          reasons: [],
          riskSignals: ['APP_ACCESS_CAPTURING', 'APP_ACCESS_CONTROLLING'],
          remediations: {
            APP_ACCESS_CAPTURING: 'CLOSE_UNKNOWN_ACCESS_RISK',
            APP_ACCESS_CONTROLLING: 'CLOSE_ALL_ACCESS_RISK',
          },
        },
        new Set<PlayIntegrityRiskSignal>([
          'APP_ACCESS_CAPTURING',
          'APP_ACCESS_CONTROLLING',
        ]),
      ),
    ).toBe('CLOSE_ALL_ACCESS_RISK');
  });

  it('evaluates a real verdict end to end', () => {
    const payload = withField(
      'accountDetails',
      'appLicensingVerdict',
      'UNLICENSED',
      withField('deviceIntegrity', 'deviceRecognitionVerdict', [
        'MEETS_BASIC_INTEGRITY',
      ]),
    );
    const result = evaluate(payload);
    expect(selectPlayIntegrityRemediation(result, none)).toBe('GET_LICENSED');
  });
});
