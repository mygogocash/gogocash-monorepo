import { useRouter } from "expo-router";
import { useState } from "react";

import { resolveSupportChatEntryEnabled, supportChatHref } from "@mobile/chat/supportChatLinks";
import { LearnCenterViewer } from "@mobile/components/LearnCenterViewer";
import { openExternalUrl } from "@mobile/components/openExternalUrl";
import { isSupportChatEnabled } from "@mobile/config/featureFlags";
import type { CustomerFaqGroup } from "@mobile/design/faqCatalog";
import { learnCenterGuideLinks, webLineOfficialFab } from "@mobile/design/webDesignParity";
import { ORDER_ID_CLAIM_ROUTE } from "@mobile/features/orderIdClaim";
import { useSessionAppChrome } from "@mobile/navigation/appChrome";
import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";

import { FaqsGuide, type FaqsGuideLinkId } from "./FaqsGuide";
import { faqsGuideFilterFor } from "./faqsGuideModel";

/** The routed rows go where today's picture cards go (ShortcutCardGroup). */
const LINK_ROUTES: Readonly<Record<Exclude<FaqsGuideLinkId, "cashback">, string>> = {
  missingOrders: ORDER_ID_CLAIM_ROUTE,
  terms: "/terms-of-service",
  withdraw: "/withdraw",
};

/**
 * FAQs design A on the real /faqs screen: today's questions, today's link
 * destinations (the cashback row opens the Learn Center article inside the
 * app, as its picture card does) and today's chat rule — the in-app chat when
 * the v2 shell, EXPO_PUBLIC_ENABLE_SUPPORT_CHAT and the market's support_chat
 * are all on (today's footer), LINE OA otherwise.
 */
export function FaqsGuideRoute({ groups, onBack, section }: { groups: readonly CustomerFaqGroup[]; onBack(): void; section: string | null }) {
  const router = useRouter();
  const chrome = useSessionAppChrome();
  const shellVariant = useCustomerShellVariant();
  const [guideUrl, setGuideUrl] = useState<string | null>(null);
  const inApp = resolveSupportChatEntryEnabled({ feature: chrome.features.support_chat, flagEnabled: isSupportChatEnabled(), shellVariant });

  return (
    <>
      <FaqsGuide
        chat={inApp ? "inApp" : "line"}
        groups={groups}
        initialFilter={faqsGuideFilterFor(section, groups)}
        onBack={onBack}
        onChat={() => {
          if (inApp) {
            router.push(supportChatHref({ src: "faqs_footer" }) as never);
            return;
          }
          openExternalUrl(webLineOfficialFab.href);
        }}
        onLink={(id) => {
          if (id === "cashback") {
            setGuideUrl(learnCenterGuideLinks.shopping);
            return;
          }
          router.push(LINK_ROUTES[id] as never);
        }}
      />
      {guideUrl ? <LearnCenterViewer onClose={() => setGuideUrl(null)} url={guideUrl} /> : null}
    </>
  );
}
