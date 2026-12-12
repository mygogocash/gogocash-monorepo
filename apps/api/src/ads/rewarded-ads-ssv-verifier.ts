import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  ADMOB_SSV_KEYS_URL,
  RewardedAdsSsvError,
  parseAdMobVerifierKeys,
  verifyRewardedSsvCallback,
  type RewardedSsvSignedForm,
  type VerifiedRewardedSsv,
} from './rewarded-ads-ssv';

const KEY_CACHE_TTL_MS = 60 * 60 * 1000;
const KEY_FETCH_TIMEOUT_MS = 5_000;

type KeyCache = { at: number; keys: Map<string, string> };

@Injectable()
export class RewardedAdsSsvVerifier {
  private readonly logger = new Logger(RewardedAdsSsvVerifier.name);
  private cache: KeyCache | null = null;

  async verify(queryString: string): Promise<VerifiedRewardedSsv> {
    const keys = await this.loadKeys();
    // Which text the signature covered: the query as sent, or its decoded
    // form as Google's reference verifier reads it. Never a field's value.
    const onSignatureVerified = (form: RewardedSsvSignedForm) =>
      this.logger.log(`rewarded_ads_ssv_verified form=${form}`);
    try {
      return verifyRewardedSsvCallback({
        queryString,
        publicKeyPemForKeyId: (keyId) => keys.get(keyId) ?? null,
        onSignatureVerified,
      });
    } catch (error) {
      if (
        error instanceof RewardedAdsSsvError &&
        error.code === 'unknown_key'
      ) {
        const refreshed = await this.loadKeys(true);
        return verifyRewardedSsvCallback({
          queryString,
          publicKeyPemForKeyId: (keyId) => refreshed.get(keyId) ?? null,
          onSignatureVerified,
        });
      }
      throw error;
    }
  }

  private keysUnavailable(): never {
    throw new ServiceUnavailableException({
      code: 'REWARDED_ADS_SSV_KEYS_UNAVAILABLE',
      message: 'Rewarded-ad verification keys are temporarily unavailable.',
    });
  }

  private async loadKeys(force = false): Promise<Map<string, string>> {
    if (!force && this.cache && Date.now() - this.cache.at < KEY_CACHE_TTL_MS) {
      return this.cache.keys;
    }
    let response: Response;
    try {
      response = await fetch(ADMOB_SSV_KEYS_URL, {
        redirect: 'error',
        signal: AbortSignal.timeout(KEY_FETCH_TIMEOUT_MS),
      });
    } catch {
      if (this.cache) return this.cache.keys;
      this.keysUnavailable();
    }
    if (!response.ok) {
      if (this.cache) return this.cache.keys;
      this.keysUnavailable();
    }
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      if (this.cache) return this.cache.keys;
      this.keysUnavailable();
    }
    const keys = parseAdMobVerifierKeys(parsed);
    if (keys.size === 0) {
      if (this.cache) return this.cache.keys;
      this.keysUnavailable();
    }
    this.cache = { at: Date.now(), keys };
    return keys;
  }
}
