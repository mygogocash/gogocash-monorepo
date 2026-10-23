import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import type { RuntimeLegalDocumentState } from "./useRuntimeLegalDocument";

/**
 * Stands in for a legal article whose text has not arrived. The text loads on
 * demand (#3929), so a reader normally sees the skeleton for one chunk fetch.
 * Embedded: it sits inside the page's chrome, never instead of it.
 */
export function LegalArticlePending({
  onRetry,
  status,
}: {
  onRetry(): void;
  status: RuntimeLegalDocumentState["status"];
}) {
  if (status === "unavailable") {
    return (
      <CustomerRouteState
        action={{ label: "Try again", onPress: onRetry }}
        body="This legal document is not available on this device yet."
        embedded
        testID="legal-document-unavailable"
        title="Document unavailable"
        variant="offline"
      />
    );
  }
  return (
    <CustomerRouteState embedded testID="legal-document-loading" variant="loading" />
  );
}
