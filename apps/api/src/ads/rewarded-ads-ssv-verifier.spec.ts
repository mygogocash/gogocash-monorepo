import { createSign, generateKeyPairSync, type KeyObject } from 'node:crypto';

import { Logger } from '@nestjs/common';

import { ADMOB_SSV_KEYS_URL } from './rewarded-ads-ssv';
import { RewardedAdsSsvVerifier } from './rewarded-ads-ssv-verifier';

const KEY_ID = '3335741209';
const CONTENT =
  'custom_data=00000000-0000-4000-8000-000000000001&reward_item=Bonus%20Points&transaction_id=tx-1&user_id=6571f0e2a1b2c3d4e5f60718';

function signed(privateKey: KeyObject, text: string): string {
  const signer = createSign('SHA256');
  signer.update(text, 'utf8');
  signer.end();
  return signer
    .sign({ key: privateKey, dsaEncoding: 'der' })
    .toString('base64url');
}

function p256(): { pem: string; privateKey: KeyObject } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });
  return {
    pem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKey,
  };
}

function keyList(keys: Array<{ keyId: number; pem: string }>): Response {
  return new Response(JSON.stringify({ keys }), { status: 200 });
}

describe('RewardedAdsSsvVerifier (#9046 follow-up)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('logs which form of the query its signature verified, and no value of the callback', async () => {
    const { pem, privateKey } = p256();
    const fetchKeys = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () =>
        keyList([{ keyId: Number(KEY_ID), pem }]),
      );
    const log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    const verifier = new RewardedAdsSsvVerifier();

    await verifier.verify(
      `${CONTENT}&signature=${signed(privateKey, CONTENT)}&key_id=${KEY_ID}`,
    );
    await verifier.verify(
      `${CONTENT}&signature=${signed(privateKey, decodeURIComponent(CONTENT))}&key_id=${KEY_ID}`,
    );

    expect(log.mock.calls).toEqual([
      ['rewarded_ads_ssv_verified form=raw'],
      ['rewarded_ads_ssv_verified form=decoded'],
    ]);
    // The keys came from Google's list, read once and cached.
    expect(fetchKeys.mock.calls.map(([url]) => url)).toEqual([
      ADMOB_SSV_KEYS_URL,
    ]);
  });

  it('logs the form, too, for a callback whose key arrived with a reload of the list', async () => {
    const current = p256();
    const older = p256();
    const lists = [
      keyList([{ keyId: 1, pem: older.pem }]),
      keyList([{ keyId: Number(KEY_ID), pem: current.pem }]),
    ];
    const fetchKeys = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => lists.shift() as Response);
    const log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);

    await new RewardedAdsSsvVerifier().verify(
      `${CONTENT}&signature=${signed(current.privateKey, decodeURIComponent(CONTENT))}&key_id=${KEY_ID}`,
    );

    expect(log.mock.calls).toEqual([
      ['rewarded_ads_ssv_verified form=decoded'],
    ]);
    expect(fetchKeys).toHaveBeenCalledTimes(2);
  });
});
