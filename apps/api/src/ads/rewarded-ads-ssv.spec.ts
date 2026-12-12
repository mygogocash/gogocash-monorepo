import { generateKeyPairSync, createSign, type KeyObject } from 'node:crypto';

import {
  ADMOB_SSV_KEYS_URL,
  RewardedAdsSsvError,
  extractSsvQueryString,
  parseAdMobVerifierKeys,
  verifyRewardedSsvCallback,
} from './rewarded-ads-ssv';

function generateP256() {
  return generateKeyPairSync('ec', { namedCurve: 'P-256' });
}

function signRewardedSsvQueryForTests(input: {
  privateKey: KeyObject;
  keyId: string;
  params: Record<string, string>;
}): string {
  const content = Object.keys(input.params)
    .sort()
    .map((key) => `${key}=${input.params[key]}`)
    .join('&');
  const sign = createSign('SHA256');
  sign.update(content, 'utf8');
  sign.end();
  const signature = sign
    .sign({ key: input.privateKey, dsaEncoding: 'der' })
    .toString('base64url');
  return `${content}&signature=${signature}&key_id=${input.keyId}`;
}

describe('AdMob SSV verification', () => {
  const keyId = '1916455855';

  it('parses AdMob verifier keys without trusting the JSON shape', () => {
    expect(parseAdMobVerifierKeys(null).size).toBe(0);
    expect(parseAdMobVerifierKeys('nope').size).toBe(0);
    expect(
      parseAdMobVerifierKeys({ keys: [{ keyId: 1, pem: 'nope' }] }).size,
    ).toBe(0);
    const pem =
      '-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE\n-----END PUBLIC KEY-----';
    const keys = parseAdMobVerifierKeys({
      keys: [{ keyId: 1916455855, pem }],
    });
    expect(keys.get('1916455855')).toBe(pem);
  });

  it('pins the official AdMob verifier key URL', () => {
    expect(ADMOB_SSV_KEYS_URL).toBe(
      'https://www.gstatic.com/admob/reward/verifier-keys.json',
    );
  });

  it('accepts a DER ECDSA P-256 SHA256 signature over the query before signature=', () => {
    const { publicKey, privateKey } = generateP256();
    const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const query = signRewardedSsvQueryForTests({
      privateKey,
      keyId,
      params: {
        ad_network: '5450213213286189855',
        ad_unit: '2747237135',
        custom_data: 'permit-1',
        reward_amount: '1',
        reward_item: 'coins',
        timestamp: '1507770365237823',
        transaction_id: '18fa792de1bca816048293fc71035638',
        user_id: '64b000000000000000000001',
      },
    });

    const verified = verifyRewardedSsvCallback({
      queryString: query,
      publicKeyPemForKeyId: (id) => (id === keyId ? pem : null),
    });
    expect(verified.transaction_id).toBe('18fa792de1bca816048293fc71035638');
    expect(verified.custom_data).toBe('permit-1');
    expect(verified.user_id).toBe('64b000000000000000000001');
  });

  it('rejects a tampered query and an unknown key_id', () => {
    const { publicKey, privateKey } = generateP256();
    const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const query = signRewardedSsvQueryForTests({
      privateKey,
      keyId,
      params: {
        custom_data: 'permit-1',
        transaction_id: 'abc',
        user_id: 'user-1',
      },
    });
    const tampered = query.replace('permit-1', 'permit-2');
    expect(() =>
      verifyRewardedSsvCallback({
        queryString: tampered,
        publicKeyPemForKeyId: () => pem,
      }),
    ).toThrow(RewardedAdsSsvError);

    expect(() =>
      verifyRewardedSsvCallback({
        queryString: query,
        publicKeyPemForKeyId: () => null,
      }),
    ).toThrow(RewardedAdsSsvError);
  });

  describe('a signed callback that carries no permit', () => {
    // The AdMob console's "Verify URL" check must pass before SSV setup can
    // finish (support.google.com/admob/answer/9603226), and Google expects
    // HTTP 200. Its User ID and Custom data fields are optional, so the check
    // can arrive signed but with neither.
    function caughtFrom(run: () => unknown): RewardedAdsSsvError {
      try {
        run();
      } catch (error) {
        if (error instanceof RewardedAdsSsvError) return error;
        throw error;
      }
      throw new Error('expected a RewardedAdsSsvError');
    }
    const consoleCheck = {
      ad_network: '5450213213286189855',
      ad_unit: '1234567890',
      reward_amount: '1',
      reward_item: 'Reward',
      timestamp: '1765432100000',
      transaction_id: '123456789',
    };

    it('is no_permit, not a malformed callback, when custom_data and user_id are absent', () => {
      const { publicKey, privateKey } = generateP256();
      const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
      const query = signRewardedSsvQueryForTests({
        privateKey,
        keyId,
        params: consoleCheck,
      });
      expect(
        caughtFrom(() =>
          verifyRewardedSsvCallback({
            queryString: query,
            publicKeyPemForKeyId: () => pem,
          }),
        ).code,
      ).toBe('no_permit');
    });

    it('is no_permit when only user_id is missing', () => {
      const { publicKey, privateKey } = generateP256();
      const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
      const query = signRewardedSsvQueryForTests({
        privateKey,
        keyId,
        params: { ...consoleCheck, custom_data: 'permit-1' },
      });
      expect(
        caughtFrom(() =>
          verifyRewardedSsvCallback({
            queryString: query,
            publicKeyPemForKeyId: () => pem,
          }),
        ).code,
      ).toBe('no_permit');
    });

    it('stays invalid_signature when the signature does not verify', () => {
      const attacker = generateP256();
      const honestPem = generateP256()
        .publicKey.export({ type: 'spki', format: 'pem' })
        .toString();
      const query = signRewardedSsvQueryForTests({
        privateKey: attacker.privateKey,
        keyId,
        params: consoleCheck,
      });
      expect(
        caughtFrom(() =>
          verifyRewardedSsvCallback({
            queryString: query,
            publicKeyPemForKeyId: () => honestPem,
          }),
        ).code,
      ).toBe('invalid_signature');
    });
  });

  it('rejects a signature produced by a different key', () => {
    const attacker = generateP256();
    const honest = generateP256();
    const honestPem = honest.publicKey
      .export({ type: 'spki', format: 'pem' })
      .toString();
    const query = signRewardedSsvQueryForTests({
      privateKey: attacker.privateKey,
      keyId,
      params: { transaction_id: 'tx-1', user_id: 'u1', custom_data: 'p1' },
    });
    expect(() =>
      verifyRewardedSsvCallback({
        queryString: query,
        publicKeyPemForKeyId: () => honestPem,
      }),
    ).toThrow(RewardedAdsSsvError);
  });

  it('verifies the raw query bytes, not decoded-and-reserialized params', () => {
    const { publicKey, privateKey } = generateP256();
    const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const content = 'custom_data=a%2Bb&transaction_id=tx&user_id=u1';
    const sign = createSign('SHA256');
    sign.update(content, 'utf8');
    sign.end();
    const signature = sign
      .sign({ key: privateKey, dsaEncoding: 'der' })
      .toString('base64url');
    const query = `${content}&signature=${signature}&key_id=${keyId}`;
    const verified = verifyRewardedSsvCallback({
      queryString: query,
      publicKeyPemForKeyId: () => pem,
    });
    expect(verified.custom_data).toBe('a+b');
  });

  it('extracts the raw query from GET originalUrl and does not rebuild req.query', () => {
    expect(
      extractSsvQueryString({
        originalUrl:
          '/ads/rewarded/ssv?transaction_id=tx&signature=sig&key_id=1',
        url: '/ads/rewarded/ssv?transaction_id=tx&signature=sig&key_id=1',
        query: { transaction_id: 'reordered' },
      }),
    ).toBe('transaction_id=tx&signature=sig&key_id=1');
    expect(
      extractSsvQueryString({
        originalUrl: '/ads/rewarded/ssv',
        url: '/ads/rewarded/ssv',
        rawBody: Buffer.from('transaction_id=tx&signature=sig&key_id=1'),
      }),
    ).toBe('transaction_id=tx&signature=sig&key_id=1');
  });
});

describe("AdMob SSV verification over the decoded query, as Google's reference verifier reads it (#9046 follow-up)", () => {
  const KEY_ID = '3335741209';
  const PERMIT = '00000000-0000-4000-8000-000000000001';
  const MEMBER = '6571f0e2a1b2c3d4e5f60718';

  /**
   * A callback in the format Google documents for rewarded-ad SSV
   * (developers.google.com/admob/android/ssv): its parameters in that
   * order, then signature and key_id last. Google publishes no complete
   * signed example (the sample URL there elides the signature), so a local
   * P-256 key signs it, over the text `signs` names: the query as sent, or
   * the query as Tink's RewardedAdsVerifier reads it
   * (java.net.URI.getQuery(): %XX escapes decoded as UTF-8, a '+' left as
   * it is). `rewardItem` and `customData` are as sent, escapes and all.
   */
  function googleCallback(input: {
    signs: 'raw' | 'decoded';
    rewardItem?: string;
    customData?: string;
  }): { query: string; pem: string } {
    const { publicKey, privateKey } = generateP256();
    const content = [
      'ad_network=5450213213286189855',
      'ad_unit=9016380623',
      `custom_data=${input.customData ?? PERMIT}`,
      'reward_amount=1',
      `reward_item=${input.rewardItem ?? 'Reward'}`,
      'timestamp=1765439104000',
      'transaction_id=0123456789abcdef',
      `user_id=${MEMBER}`,
    ].join('&');
    const signer = createSign('SHA256');
    signer.update(
      input.signs === 'raw' ? content : decodeURIComponent(content),
      'utf8',
    );
    signer.end();
    const signature = signer
      .sign({ key: privateKey, dsaEncoding: 'der' })
      .toString('base64url');
    return {
      query: `${content}&signature=${signature}&key_id=${KEY_ID}`,
      pem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    };
  }

  function verify(
    callback: { query: string; pem: string },
    onSignatureVerified: jest.Mock = jest.fn(),
  ) {
    return verifyRewardedSsvCallback({
      queryString: callback.query,
      publicKeyPemForKeyId: (id) => (id === KEY_ID ? callback.pem : null),
      onSignatureVerified,
    });
  }

  function codeOf(run: () => unknown): string {
    try {
      run();
    } catch (error) {
      if (error instanceof RewardedAdsSsvError) return error.code;
      throw error;
    }
    throw new Error('expected a RewardedAdsSsvError');
  }

  it('replays a callback in the format Google documents, as the Worker forwards it, and says the query as sent verified', () => {
    const callback = googleCallback({ signs: 'raw' });
    // What the Worker forwards, then what Express hands the controller.
    const incoming = new URL(
      `https://api.example.com/ads/rewarded/ssv?${callback.query}`,
    );
    const queryString = extractSsvQueryString({
      originalUrl: `${incoming.pathname}${incoming.search}`,
    });
    expect(queryString).toBe(callback.query);
    const onSignatureVerified = jest.fn();

    expect(
      verify({ query: queryString, pem: callback.pem }, onSignatureVerified),
    ).toEqual({
      ad_network: '5450213213286189855',
      ad_unit: '9016380623',
      custom_data: PERMIT,
      reward_amount: '1',
      reward_item: 'Reward',
      timestamp: '1765439104000',
      transaction_id: '0123456789abcdef',
      user_id: MEMBER,
      key_id: KEY_ID,
    });
    expect(onSignatureVerified.mock.calls).toEqual([['raw']]);
  });

  it('tries the query as sent first: one signed as sent with a %20 verifies as raw', () => {
    const onSignatureVerified = jest.fn();
    const verified = verify(
      googleCallback({ signs: 'raw', rewardItem: 'Bonus%20Points' }),
      onSignatureVerified,
    );
    expect(verified.reward_item).toBe('Bonus Points');
    expect(onSignatureVerified.mock.calls).toEqual([['raw']]);
  });

  it('verifies a callback signed over its decoded text when reward_item carries a %20', () => {
    const onSignatureVerified = jest.fn();
    const verified = verify(
      googleCallback({ signs: 'decoded', rewardItem: 'Bonus%20Points' }),
      onSignatureVerified,
    );
    expect(verified.reward_item).toBe('Bonus Points');
    expect(verified.custom_data).toBe(PERMIT);
    expect(verified.user_id).toBe(MEMBER);
    expect(verified.transaction_id).toBe('0123456789abcdef');
    expect(onSignatureVerified.mock.calls).toEqual([['decoded']]);
  });

  it('verifies a callback signed over its decoded text when reward_item is Thai text', () => {
    const thai = 'คะแนนโบนัส';
    const onSignatureVerified = jest.fn();
    const verified = verify(
      googleCallback({
        signs: 'decoded',
        rewardItem: encodeURIComponent(thai),
      }),
      onSignatureVerified,
    );
    expect(verified.reward_item).toBe(thai);
    expect(onSignatureVerified.mock.calls).toEqual([['decoded']]);
  });

  it('keeps a plus a plus, as the text Google signs holds it, in either form', () => {
    const raw = jest.fn();
    expect(
      verify(googleCallback({ signs: 'raw', rewardItem: 'Bonus+Points' }), raw)
        .reward_item,
    ).toBe('Bonus+Points');
    expect(raw.mock.calls).toEqual([['raw']]);

    const decoded = jest.fn();
    expect(
      verify(
        googleCallback({ signs: 'decoded', rewardItem: 'Bonus+Points%21' }),
        decoded,
      ).reward_item,
    ).toBe('Bonus+Points!');
    expect(decoded.mock.calls).toEqual([['decoded']]);
  });

  it("refuses a callback whose decoded name or value carries an '&' or an '=', in either form, though its signature verified", () => {
    const cases: Array<[{ query: string; pem: string }, 'raw' | 'decoded']> = [
      // Signed over the decoded text, which then holds a second user_id.
      [
        googleCallback({
          signs: 'decoded',
          customData: `${PERMIT}%26user_id%3D6571f0e2a1b2c3d4e5f60799`,
        }),
        'decoded',
      ],
      // Signed as sent: its decoded form would split into other fields.
      [googleCallback({ signs: 'raw', rewardItem: 'a%3Db' }), 'raw'],
      [googleCallback({ signs: 'raw', rewardItem: 'a%26b' }), 'raw'],
      [googleCallback({ signs: 'raw', rewardItem: 'a=b' }), 'raw'],
    ];
    for (const [callback, form] of cases) {
      const onSignatureVerified = jest.fn();
      expect(codeOf(() => verify(callback, onSignatureVerified))).toBe(
        'ambiguous_field',
      );
      expect(onSignatureVerified.mock.calls).toEqual([[form]]);
    }

    // A name, too.
    const { publicKey, privateKey } = generateP256();
    const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const query = signRewardedSsvQueryForTests({
      privateKey,
      keyId: KEY_ID,
      params: {
        custom_data: PERMIT,
        'note%3Dx': '1',
        transaction_id: 'tx-1',
        user_id: MEMBER,
      },
    });
    expect(codeOf(() => verify({ query, pem }))).toBe('ambiguous_field');
  });

  it("refuses a value that does not percent-decode, which Google's verifier could not read", () => {
    const onSignatureVerified = jest.fn();
    expect(
      codeOf(() =>
        verify(
          googleCallback({ signs: 'raw', rewardItem: '100%' }),
          onSignatureVerified,
        ),
      ),
    ).toBe('ambiguous_field');
    expect(onSignatureVerified.mock.calls).toEqual([['raw']]);
  });

  it('reads the first of a repeated name, as it did before', () => {
    const { publicKey, privateKey } = generateP256();
    const content = `custom_data=${PERMIT}&transaction_id=tx-1&user_id=${MEMBER}&user_id=6571f0e2a1b2c3d4e5f60799`;
    const signer = createSign('SHA256');
    signer.update(content, 'utf8');
    signer.end();
    const signature = signer
      .sign({ key: privateKey, dsaEncoding: 'der' })
      .toString('base64url');
    expect(
      verify({
        query: `${content}&signature=${signature}&key_id=${KEY_ID}`,
        pem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      }).user_id,
    ).toBe(MEMBER);
  });

  it('refuses a tampered value under either form, and reports no form', () => {
    const raw = googleCallback({ signs: 'raw' });
    const decoded = googleCallback({
      signs: 'decoded',
      rewardItem: 'Bonus%20Points%21',
    });
    const other = '00000000-0000-4000-8000-000000000002';
    const tampered = [
      { ...raw, query: raw.query.replace(PERMIT, other) },
      { ...decoded, query: decoded.query.replace(PERMIT, other) },
      {
        ...decoded,
        query: decoded.query.replace('Bonus%20Points', 'Bonus%20Pointz'),
      },
      // A '+' is not a space in the text Google signs (the %21 keeps the
      // decoded form in play).
      {
        ...decoded,
        query: decoded.query.replace('Bonus%20Points', 'Bonus+Points'),
      },
    ];
    for (const callback of tampered) {
      const onSignatureVerified = jest.fn();
      expect(codeOf(() => verify(callback, onSignatureVerified))).toBe(
        'invalid_signature',
      );
      expect(onSignatureVerified).not.toHaveBeenCalled();
    }
  });
});
