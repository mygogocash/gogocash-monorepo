import { useRouter } from "expo-router";
import { useState } from "react";

import { LearnCenterViewer } from "@mobile/components/LearnCenterViewer";
import { openExternalUrl } from "@mobile/components/openExternalUrl";
import type { CustomerFaqGroup } from "@mobile/design/faqCatalog";
import { learnCenterGuideLinks, webLineOfficialFab } from "@mobile/design/webDesignParity";
import { ORDER_ID_CLAIM_ROUTE } from "@mobile/features/orderIdClaim";

import { FaqsGuide, type FaqsGuideLinkId } from "./FaqsGuide";
import { faqsGuideFilterFor } from "./faqsGuideModel";
import type { FaqsViewState } from "./faqsView";

/** The routed rows go where today's picture cards go (ShortcutCardGroup). */
const LINK_ROUTES: Readonly<Record<Exclude<FaqsGuideLinkId, "cashback">, string>> = {
  missingOrders: ORDER_ID_CLAIM_ROUTE,
  terms: "/terms-of-service",
  withdraw: "/withdraw",
};

/**
 * FAQs design A on the real /faqs screen: today's questions, today's link
 * destinations (the cashback row opens the Learn Center article inside the
 * app, as its picture card does) and today's chat rule.
 *
 * gogocash-v2 opens its in-app support chat here when the v2 shell, the chat
 * flag and the market's support_chat are all on. The design mix keeps the
 * legacy shell, where that rule is always off, and production has no in-app
 * chat, so the chat card always opens LINE OA, as today's page does.
 */
export function FaqsGuideRoute({
  groups,
  onBack,
  onHowItWorks,
  section,
  viewState,
}: {
  groups: readonly CustomerFaqGroup[];
  onBack(): void;
  /** The "How GoGoCash works" row (design C1), only while its flag is on. */
  onHowItWorks?: () => void;
  section: string | null;
  /** The page's place, kept by CustomerFaqsScreen across the desktop line. */
  viewState?: FaqsViewState;
}) {
  const router = useRouter();
  const [guideUrl, setGuideUrl] = useState<string | null>(null);

  return (
    <>
      <FaqsGuide
        chat="line"
        groups={groups}
        initialFilter={faqsGuideFilterFor(section, groups)}
        onBack={onBack}
        onChat={() => openExternalUrl(webLineOfficialFab.href)}
        onHowItWorks={onHowItWorks}
        onLink={(id) => {
          if (id === "cashback") {
            setGuideUrl(learnCenterGuideLinks.shopping);
            return;
          }
          router.push(LINK_ROUTES[id] as never);
        }}
        viewState={viewState}
      />
      {guideUrl ? <LearnCenterViewer onClose={() => setGuideUrl(null)} url={guideUrl} /> : null}
    </>
  );
}
