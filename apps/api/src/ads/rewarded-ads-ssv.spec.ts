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
