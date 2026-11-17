import type { PolicyMediaAssetState } from './schemas/policy-media-asset-registry.schema';

export type { PolicyMediaAssetState };

/** A registry row as the service already returns it: a plain object. */
export type PolicyMediaRegistryRow = {
  _id?: unknown;
  url_hash: string;
  url: string;
  state: PolicyMediaAssetState;
  revision: number;
  provider: 'r2';
  ownership: 'command-owned';
  owner_key: string;
  owner_attempt_token: string;
  bucket: string;
  object_key: string;
  content_sha256: string;
  original_name: string;
  content_type?: string;
  delete_token?: string;
  delete_lease_expires_at?: Date;
  deleting_at?: Date;
  deleted_at?: Date;
  last_failure_at?: Date;
  last_error?: string;
};

export type PolicyMediaReferenceCounts = {
  categories: number;
  offers: number;
  brands: number;
  total: number;
};

export type PolicyMediaAttachResult =
  { tracked: false } | { tracked: true; registry: PolicyMediaRegistryRow };

export type PolicyMediaDeleteClaimResult =
  | { claimed: false; reason: 'untracked' }
  | {
      claimed: false;
      reason: 'referenced' | 'busy';
      references: PolicyMediaReferenceCounts;
    }
  | {
      claimed: true;
      delete_token: string;
      registry: PolicyMediaRegistryRow;
      references: PolicyMediaReferenceCounts;
    };
