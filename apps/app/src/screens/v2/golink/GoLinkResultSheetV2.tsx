import { useState, type ComponentType } from "react";

import type { GoLinkProductPreview } from "@mobile/api/golinkPreview";
import type { GoLinkOfferLike } from "@mobile/features/golinkResolve";
import type { GoLinkResolutionState } from "@mobile/features/useGoLinkResolution";
import { useCopy } from "@mobile/i18n/useCopy";

import { GoLinkResultBodyV2 } from "./GoLinkResultBodyV2";
import { deriveGoLinkResultV2 } from "./goLinkResultV2Model";
import { GoLinkSheetScaffoldV2 } from "./goLinkV2Parts";
import { useGoLinkV2SheetMotion } from "./useGoLinkV2SheetMotion";

export type GoLinkResultSheetV2Props = {
  /** The pasted link. */
  href: string;
  /** False only in fixtures mode, which shows the illustrative demo. */
  live: boolean;
  match: GoLinkResolutionState;
  /** Live Open Graph fields for the pasted link; empty when unavailable. */
  productPreview: GoLinkProductPreview;
  /** API base for the merchant logo URL. */
  apiUrl: string;
  /** The screen's rate formatter; its output is shown verbatim, null shows no figure. */
  formatCashbackLabel: (offer: GoLinkOfferLike) => string | null;
  /** The screen's exclusions and T&Cs panel, shown inside this sheet. */
  TermsPanel: ComponentType<{ onBack: () => void }>;
  /** Clears the screen's preview state once the exit animation has finished. */
  onClose: () => void;
  /** The screen's Shop Now; it clears the preview state itself. */
  onShopNow: () => void;
};

/*
 * The v2 (Gojek-pattern) GoGoLink link preview: a bottom sheet with a floating
 * close, over the entry sheet, showing what the pasted link resolved to.
 *
 * CustomerGoLinkScreen renders it in place of the legacy dialog when the v2
 * shell is on, with the same state and handlers. The display fields come from
 * the same pure helpers the legacy dialog uses (see goLinkResultV2Model), and
 * the rate and the terms content come from the screen, so each has one source.
 *
 * Presentation only. Shop Now plays the exit and then calls the screen's
 * handler, once: the exit is guarded, so a double tap cannot hand off twice,
 * and onClose is not also called because the screen's Shop Now already clears
 * the preview. Close, the backdrop and a notice's Close pill play the exit and
 * then call onClose.
 */
export function GoLinkResultSheetV2(props: GoLinkResultSheetV2Props) {
  const { onClose, onShopNow, TermsPanel } = props;
  const tc = useCopy();
  const [termsPanelOpen, setTermsPanelOpen] = useState(false);
  // Local on purpose: the screen mounts this sheet per preview, so the chip
  // comes back on every new paste for free.
  const [successBarDismissed, setSuccessBarDismissed] = useState(false);
  const { backdropOpacity, exit, isClosing, sheetTranslateY } = useGoLinkV2SheetMotion({
    onDismiss: onClose,
  });
  const result = deriveGoLinkResultV2(props);

  return (
    <GoLinkSheetScaffoldV2
      accessibilityLabel={tc("GoGoLink link preview")}
      backdropLabel={tc("Close link preview backdrop")}
      backdropOpacity={backdropOpacity}
      backdropTestID="golink-v2-result-backdrop"
      closeLabel={tc("Close link preview")}
      closeTestID="golink-v2-result-close"
      isClosing={isClosing}
      onClose={() => exit()}
      sheetTranslateY={sheetTranslateY}
      testID="golink-v2-result"
      zIndex={RESULT_LAYER_Z}
    >
      {termsPanelOpen ? (
        <TermsPanel onBack={() => setTermsPanelOpen(false)} />
      ) : (
        <GoLinkResultBodyV2
          onCloseAction={() => exit()}
          onDismissSuccess={() => setSuccessBarDismissed(true)}
          onOpenTerms={() => setTermsPanelOpen(true)}
          onShopNow={() => exit(onShopNow)}
          result={result}
          successVisible={!successBarDismissed}
        />
      )}
    </GoLinkSheetScaffoldV2>
  );
}

/** Above the guide (80), below the consent wall (100). */
const RESULT_LAYER_Z = 90;
