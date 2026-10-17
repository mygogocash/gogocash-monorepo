import type { ThemeColors } from "@mobile/theme/colorPalettes";

/*
 * Support-thread surfaces (in-app support chat plan §10.4, §10.7). Kept beside
 * the chat primitives rather than in v2Tokens.ts: only the thread reads them.
 * Every text pair is measured in support-thread-model.test.ts:
 * - light: outgoing #D8F8EF / incoming #FFFFFF with #1F2421 text (13.95:1),
 *   timestamps #55606B (5.68:1 on the tint);
 * - dark: outgoing #0D3D32 (10.18:1) and incoming #1F2522 (13.09:1) with
 *   #E8ECEA text, timestamps #9AA3A0 (4.69:1), hairline #242A28.
 * Flat in both themes: bubbles carry no shadow.
 */
export type ChatSurfaces = {
  readonly outgoing: string;
  readonly incoming: string;
  /** 1dp edge on incoming bubbles. */
  readonly incomingBorder: string;
  readonly text: string;
  readonly timestamp: string;
};

export function chatSurfaces(colors: Pick<ThemeColors, "isDark">): ChatSurfaces {
  return colors.isDark
    ? {
        outgoing: "#0D3D32",
        incoming: "#1F2522",
        incomingBorder: "#242A28",
        text: "#E8ECEA",
        timestamp: "#9AA3A0",
      }
    : {
        outgoing: "#D8F8EF",
        incoming: "#FFFFFF",
        incomingBorder: "#EFEFEF",
        text: "#1F2421",
        timestamp: "#55606B",
      };
}

/** Bubble max width: the opposite side keeps at least 64dp (about 75%). */
export const CHAT_BUBBLE_MAX_WIDTH = "75%";
/** Space between runs from different senders, and within a run. */
export const CHAT_GROUP_GAP = 12;
export const CHAT_ITEM_GAP = 4;
