import { useContext, type ReactNode } from "react";
import { IntlContext, type MessageDescriptor } from "react-intl";

import { ToastContext } from "@mobile/hooks/useToast";

import { ApiError } from "@mobile/api/client";
import { isMaintenanceError } from "@mobile/api/maintenanceError";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { toastErrorMessages } from "@mobile/i18n/toastMessages";
import { requestLegalAcceptancePrompt } from "@mobile/legal/legalAcceptanceRecheck";
import type { CustomerAccountResourceResult } from "@mobile/account/customerAccountResource";

/**
 * #1440 — a stale-Terms member loading a `@TermsAccess('current_required')`
 * resource gets a 428 whose body already names the remedy ("Review and accept
 * the current Terms to continue"), but every one of these screens lives under
 * `/profile*`, which `isLegalReacceptanceAllowedPath` excludes from the gate.
 * "Try again" re-fires the identical refusal forever.
 */
const TERMS_REQUIRED_STATUS = 428;

function isTermsRequiredError(error: unknown): boolean {
  return error instanceof ApiError && error.status === TERMS_REQUIRED_STATUS;
}

// Localized labels for the `resourceLabel` values callers pass in (e.g. "wallet" -> Thai "กระเป๋าเงิน").
// Keyed by the English label; `defaultMessage` keeps the English correct and also covers the
// no-IntlProvider path. Unknown labels fall back to the raw value verbatim.
const RESOURCE_LABEL_MESSAGES: Record<string, MessageDescriptor> = {
  billing: { defaultMessage: "billing", id: "mobileResourceLabelBilling" },
  catalog: { defaultMessage: "catalog", id: "mobileResourceLabelCatalog" },
  "merchant catalog": {
    defaultMessage: "merchant catalog",
    id: "mobileResourceLabelMerchantCatalog",
  },
  "merchant details": {
    defaultMessage: "merchant details",
    id: "mobileResourceLabelMerchantDetails",
  },
  offers: { defaultMessage: "offers", id: "mobileResourceLabelOffers" },
  profile: { defaultMessage: "profile", id: "mobileResourceLabelProfile" },
  "referral activity": {
    defaultMessage: "referral activity",
    id: "mobileResourceLabelReferralActivity",
  },
  wallet: { defaultMessage: "wallet", id: "mobileResourceLabelWallet" },
  "wallet transactions": {
    defaultMessage: "wallet transactions",
    id: "mobileResourceLabelWalletTransactions",
  },
};

// Substitute the single {label} ICU placeholder for the no-IntlProvider fallback path. react-intl
// does the real formatting when a provider is mounted (the real app); this only runs in isolation.
function fillLabel(template: string, label: string): string {
  return template.replace(/\{label\}/g, label);
}

export function CustomerAccountResourceState({
  embedded = false,
  emptyBody,
  emptyTitle,
  loadingSkeleton,
  resource,
  resourceLabel,
}: {
  embedded?: boolean;
  emptyBody?: string;
  emptyTitle?: string;
  loadingSkeleton?: ReactNode;
  resource: CustomerAccountResourceResult<unknown>;
  resourceLabel: string;
}) {
  // Reading IntlContext directly (not useIntl()) is non-throwing, so this still renders when mounted
  // outside a provider; in that case we fall back to the English defaultMessage with manual {label}.
  const intl = useContext(IntlContext);
  // Same reasoning for the toast: useToast() throws without a provider, and this
  // is a shared presentational component that renders in isolation under test.
  const toast = useContext(ToastContext);

  if (resource.status === "ready") {
    return null;
  }

  const labelDescriptor = RESOURCE_LABEL_MESSAGES[resourceLabel];
  const label =
    intl && labelDescriptor
      ? intl.formatMessage(labelDescriptor)
      : (labelDescriptor?.defaultMessage as string | undefined) ?? resourceLabel;

  const format = (descriptor: MessageDescriptor): string =>
    intl
      ? intl.formatMessage(descriptor, { label })
      : fillLabel(descriptor.defaultMessage as string, label);

  const termsRequired =
    resource.status === "error" && isTermsRequiredError(resource.error);

  /*
   * Member-tapped only — this is the whole reason the prompt channel stays
   * fenced. It fires from a button labelled "Review Terms now", never from the
   * 428 that produced this screen.
   *
   * Branch on the subscriber count for the same reason Shop Detail does: a
   * count of 0 means no gate is mounted to answer, and silently doing nothing
   * would leave the member tapping a button that visibly does nothing.
   */
  const reviewTerms = () => {
    if (requestLegalAcceptancePrompt() === 0) {
      toast?.show(
        format({
          defaultMessage:
            "We could not open the Terms right now. Please try again in a moment.",
          id: "mobileShopRedirectPromptUnavailableToast",
        }),
      );
    }
  };

  if (resource.status === "loading") {
    return (
      <CustomerRouteState
        body={format({
          defaultMessage: "Fetching the latest {label} from GoGoCash.",
          id: "mobileResourceLoadingBody",
        })}
        embedded={embedded}
        loadingSkeleton={loadingSkeleton}
        title={format({ defaultMessage: "Loading {label}", id: "mobileResourceLoadingTitle" })}
        variant="loading"
      />
    );
  }

  if (resource.status === "empty") {
    return (
      <CustomerRouteState
        body={
          emptyBody ??
          format({ defaultMessage: "There is no {label} to show yet.", id: "mobileResourceEmptyBody" })
        }
        embedded={embedded}
        title={
          emptyTitle ?? format({ defaultMessage: "No {label} yet", id: "mobileResourceEmptyTitle" })
        }
        variant="empty"
      />
    );
  }

  if (resource.status === "offline") {
    return (
      <CustomerRouteState
        action={{
          label: format({ defaultMessage: "Try again", id: "mobileResourceRetry" }),
          onPress: resource.retry,
        }}
        body={format({
          defaultMessage: "Reconnect to the internet, then reload your {label}.",
          id: "mobileResourceOfflineBody",
        })}
        embedded={embedded}
        title={format({ defaultMessage: "You are offline", id: "mobileStateOfflineTitle" })}
        variant="offline"
      />
    );
  }

  return (
    <CustomerRouteState
      action={
        resource.status !== "error"
          ? undefined
          : termsRequired
            ? {
                // #1440 — the 428 body already tells the member to accept the
                // current Terms. Make that the primary control, because "Try
                // again" re-fires the same refusal every time.
                label: format({
                  defaultMessage: "Review Terms now",
                  id: "mobileShopRedirectConsentCta",
                }),
                onPress: reviewTerms,
              }
            : {
                label: format({ defaultMessage: "Try again", id: "mobileResourceRetry" }),
                onPress: resource.retry,
              }
      }
      secondaryAction={
        resource.status === "error" && termsRequired
          ? {
              label: format({ defaultMessage: "Try again", id: "mobileResourceRetry" }),
              onPress: resource.retry,
            }
          : undefined
      }
      body={
        resource.status === "disabled"
          ? format({
              defaultMessage:
                "Your account details aren't available right now. Please try again later or contact support.",
              id: "mobileResourceDisabledBody",
            })
          : resource.status === "error" && isMaintenanceError(resource.error)
            ? // #3041 — the maintenance body is fixed English that clients must
              // never show (MaintenanceErrorBody). Several of these loads are
              // POSTs (/withdraw/check), which a window refuses too, so the
              // member reads our own translated sentence; "Try again" stays.
              format({
                defaultMessage: toastErrorMessages.maintenance,
                id: "mobileMaintenanceBreak",
              })
            : resource.status === "error" &&
                resource.error instanceof ApiError &&
                resource.error.message
              ? resource.error.message
              : format({
                  defaultMessage: "GoGoCash could not load your {label}.",
                  id: "mobileResourceErrorBody",
                })
      }
      embedded={embedded}
      title={
        resource.status === "disabled"
          ? format({ defaultMessage: "Account data unavailable", id: "mobileResourceDisabledTitle" })
          : format({ defaultMessage: "We could not load {label}", id: "mobileResourceErrorTitle" })
      }
      variant="error"
    />
  );
}
