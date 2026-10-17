import { openExternalUrl } from "@mobile/components/openExternalUrl";
import { webLineOfficialFab } from "@mobile/design/webDesignParity";

import { MissingClaimsGuide, type MissingClaimsGuideProps } from "./MissingClaimsGuide";

type Props = Omit<MissingClaimsGuideProps, "onChat">;

function openLine() {
  openExternalUrl(webLineOfficialFab.href);
}

/**
 * "แชทกับเราเกี่ยวกับคำขอนี้" (owner, 2026-10-14): in-app chat on → the chat
 * with this claim attached; off → LINE OA. gogocash-v2 turns in-app chat on
 * only in its 2.0 shell; the design mix keeps the legacy shell, where it is
 * always off, so here the button always opens LINE OA.
 */
export function MissingClaimsWithChat(props: Props) {
  return <MissingClaimsGuide {...props} onChat={openLine} />;
}
