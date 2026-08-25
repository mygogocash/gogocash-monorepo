import type { RevenueCatEntitlementSnapshot } from './revenuecat-entitlement.mapper';

export type RevenueCatEnvironment = 'production' | 'sandbox';

export type RevenueCatOptions = {
  acceptedEnvironment: RevenueCatEnvironment;
  apiBaseUrl: string;
  apiKey: string;
  enabled: boolean;
  entitlementId: string;
  pilotUserIds: readonly string[];
  productIds: string[];
  /**
   * When set, enrollment/purchase is blocked until this instant (inclusive).
   * Null means no schedule gate (legacy/staging behavior).
   */
  purchaseOpensAt: Date | null;
  restoreBehavior: 'keep_original';
  tierId: string;
  webhookAuthorization: string;
  webhookHmacSecret: string;
};

export interface RevenueCatEntitlementProvider {
  getEntitlement(appUserId: string): Promise<RevenueCatEntitlementSnapshot>;
}

export const REVENUECAT_OPTIONS = Symbol('REVENUECAT_OPTIONS');
export const REVENUECAT_ENTITLEMENT_PROVIDER = Symbol(
  'REVENUECAT_ENTITLEMENT_PROVIDER',
);
