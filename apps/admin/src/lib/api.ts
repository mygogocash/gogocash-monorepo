import { NotificationsApi } from "@/lib/api/client/notifications";

// Stable public surface: every name lib/api.ts exported before the split.
// `@public` marks names no importer uses today, which knip no longer sees as
// used in-file now that their definitions live under lib/api/client/.
export type {
  CustomerInboxThread,
  /** @public */
  CustomerInboxSnapshot,
  CustomerInboxContextSnapshot,
  CustomerInboxMessage,
  CustomerInboxThreadDetail,
  CustomerInboxListQuery,
  CustomerInboxThreadPage,
  CustomerInboxSendResult,
} from "@/lib/customerInboxTypes";
export type {
  /** @public */
  InvolveOfferImportResult,
  MarketAvailabilityRecord,
  MarketReadiness,
  /** @public */
  AppChromeRecord,
  AppChromeView,
  ProductAccessProduct,
  ProductAccessMode,
  ProductAccessView,
  ProductAccessGrantRow,
  /** @public */
  ProductAccessGrantsView,
  HomeLayoutView,
  MarketAvailabilityView,
  /** @public */
  CanonicalBrand,
  AffiliateIntegrationCandidate,
  /** @public */
  AffiliateIntegrationSyncResult,
  /** @public */
  AttachAffiliateIntegrationInput,
} from "@/lib/api/client/types";
export {
  /** @public */
  DashboardResponseCompatibilityError,
} from "@/lib/api/client/dashboardDecoders";

/**
 * The admin REST client. Its methods live in per-domain classes under
 * lib/api/client/, chained from the shared request core (core.ts) to
 * NotificationsApi; this module only assembles the singleton.
 */
class ApiClient extends NotificationsApi {}

// Export singleton instance
export const apiClient = new ApiClient();
export default apiClient;
