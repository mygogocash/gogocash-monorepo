import { Injectable } from '@nestjs/common';
import { isBrandAffiliateRoutingEnabled } from 'src/brand/brand.service';
import { areNotificationCampaignsEnabled } from 'src/notification-campaign/notification-campaign-enabled';
import { isMissingOrderEvidenceEnabled } from 'src/offer/missing-order-evidence.constraints';
import { isQuestRevisionWorkflowEnabled } from 'src/point/quest-revision-readiness';

export type AdminFeatureKey =
  | 'notification_campaign_sending'
  | 'quest_revisions'
  | 'brand_affiliate_linking'
  | 'missing_order_evidence';

export type AdminFeatureStatus = {
  key: AdminFeatureKey;
  label: string;
  enabled: boolean;
  /** Plain words for an admin: what "off" means for them, and who turns it on. */
  when_off: string;
};

type FeatureDefinition = Omit<AdminFeatureStatus, 'enabled'> & {
  isEnabled: () => boolean;
};

/*
 * Each entry asks the owning module's own predicate, never the variable, so
 * this view cannot disagree with what the API enforces. The switches do not
 * share a spelling ('1' for campaigns and evidence, 'true' for the others),
 * and a second reader of the raw variable would drift.
 */
const FEATURES: readonly FeatureDefinition[] = [
  {
    key: 'notification_campaign_sending',
    label: 'Send notification campaigns',
    when_off:
      'Campaigns can be written, previewed and saved, but not sent. Engineering turns sending on after a dry run.',
    isEnabled: () => areNotificationCampaignsEnabled(),
  },
  {
    key: 'quest_revisions',
    label: "Change a running quest's rewards (future revisions)",
    when_off:
      'A quest that has started keeps its rewards. To offer different rewards, create a new quest.',
    isEnabled: () => isQuestRevisionWorkflowEnabled(),
  },
  {
    key: 'brand_affiliate_linking',
    label: 'Link a brand to Involve or a tracking URL',
    when_off:
      'Brands can be created without a link. Engineering must finish a one-time database step before linking can be turned on.',
    isEnabled: () => isBrandAffiliateRoutingEnabled(),
  },
  {
    key: 'missing_order_evidence',
    label: 'Customer proof on missing-order claims',
    when_off:
      'Customers cannot attach proof yet, so claims arrive without it. This turns on once the app can upload proof.',
    isEnabled: () => isMissingOrderEvidenceEnabled(),
  },
];

/** Read-only state of the server switches admins run into (#2886). */
@Injectable()
export class FeatureStatusService {
  list(): { features: AdminFeatureStatus[] } {
    return {
      features: FEATURES.map(({ isEnabled, ...feature }) => ({
        ...feature,
        enabled: isEnabled(),
      })),
    };
  }
}
