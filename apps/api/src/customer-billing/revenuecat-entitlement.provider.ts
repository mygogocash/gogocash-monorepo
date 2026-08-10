import {
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  mapRevenueCatSubscriber,
  type RevenueCatEntitlementSnapshot,
} from './revenuecat-entitlement.mapper';
import {
  REVENUECAT_OPTIONS,
  type RevenueCatEntitlementProvider,
  type RevenueCatOptions,
} from './revenuecat.types';

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Injectable()
export class RevenueCatApiEntitlementProvider implements RevenueCatEntitlementProvider {
  constructor(
    @Inject(REVENUECAT_OPTIONS)
    private readonly options: RevenueCatOptions,
  ) {}

  async getEntitlement(
    appUserId: string,
  ): Promise<RevenueCatEntitlementSnapshot> {
    if (!this.options.enabled || !this.options.apiKey) {
      throw new ServiceUnavailableException(
        'Membership verification is temporarily unavailable.',
      );
    }
    if (!UUID_V4.test(appUserId)) {
      throw new ServiceUnavailableException(
        'Membership identity could not be verified.',
      );
    }

    let response: Response;
    try {
      response = await this.request(
        `${this.options.apiBaseUrl}/subscribers/${encodeURIComponent(appUserId)}`,
        {
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${this.options.apiKey}`,
            'Content-Type': 'application/json',
          },
          method: 'GET',
          signal: AbortSignal.timeout(5_000),
        },
      );
    } catch {
      throw new ServiceUnavailableException(
        'Membership verification is temporarily unavailable.',
      );
    }
    if (response.status !== 200 && response.status !== 201) {
      throw new ServiceUnavailableException(
        'Membership verification is temporarily unavailable.',
      );
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new ServiceUnavailableException(
        'Membership verification returned an invalid response.',
      );
    }
    const mapped = mapRevenueCatSubscriber(payload, this.options.entitlementId);
    if (mapped.status === 'invalid') {
      throw new ServiceUnavailableException(
        'Membership verification returned an invalid response.',
      );
    }
    if (mapped.originalAppUserId !== appUserId) {
      throw new ServiceUnavailableException(
        'Membership identity could not be verified.',
      );
    }
    return mapped;
  }

  protected request(url: string, init: RequestInit): Promise<Response> {
    return fetch(url, init);
  }
}
