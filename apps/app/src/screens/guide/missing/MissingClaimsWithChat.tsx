import { useRouter } from "expo-router";

import { resolveSupportChatEntryEnabled, supportChatHref, supportContextFor } from "@mobile/chat/supportChatLinks";
import { openExternalUrl } from "@mobile/components/openExternalUrl";
import { isSupportChatEnabled } from "@mobile/config/featureFlags";
import { webLineOfficialFab } from "@mobile/design/webDesignParity";
import { useSessionAppChrome } from "@mobile/navigation/appChrome";
import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";

import { MissingClaimsGuide, type MissingClaimsGuideProps } from "./MissingClaimsGuide";

type Props = Omit<MissingClaimsGuideProps, "onChat">;

function openLine() {
  openExternalUrl(webLineOfficialFab.href);
}

/**
 * "แชทกับเราเกี่ยวกับคำขอนี้" (owner, 2026-10-14): in-app chat on → the chat
 * with this claim attached; off → LINE OA. "On" is today's own switch for the
 * claim's chat entry (v2 shell, EXPO_PUBLIC_ENABLE_SUPPORT_CHAT, the market's
 * support_chat live), read the same way: nothing is read while it is off.
 */
export function MissingClaimsWithChat(props: Props) {
  const variant = useCustomerShellVariant();
  if (variant !== "v2" || !isSupportChatEnabled()) {
    return <MissingClaimsGuide {...props} onChat={openLine} />;
  }
  return <ChromeChatClaims {...props} />;
}

function ChromeChatClaims(props: Props) {
  const router = useRouter();
  const chrome = useSessionAppChrome();
  const inApp = resolveSupportChatEntryEnabled({ feature: chrome.features.support_chat, flagEnabled: true, shellVariant: "v2" });
  return (
    <MissingClaimsGuide
      {...props}
      onChat={(claimId) => {
        const context = inApp ? supportContextFor("missing_order", claimId) : null;
        if (context) {
          router.push(supportChatHref({ context, src: "missing_order_detail" }) as never);
          return;
        }
        openLine();
      }}
    />
  );
}
