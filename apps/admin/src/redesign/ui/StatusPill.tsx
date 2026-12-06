import type { ReactNode } from "react";

import { isAdminDesignMixOn } from "@/config/adminDesignMix";

import { FrameIcon, type FrameIconName } from "../frame/frameIcons";
import {
  STATUS_TONE_CLASSES,
  STATUS_TONES,
  type StatusName,
  type StatusTone,
} from "./statusTones";

type Props = (
  | {
      /** A pill from status-language.md; its words are the label. */
      status: StatusName;
      tone?: never;
      label?: never;
    }
  | {
      /** Free text in sentence case, e.g. a partner source or `personRoleLabel` ("Admin · krit.s"). */
      label: string;
      tone: StatusTone;
      status?: never;
    }
) & {
  /** One caption fact under the pill: a date, "Not paid yet", a reason. */
  sub?: ReactNode;
  /** A 12px line icon before the words, in the pill's ink (a tick on "Default"). */
  icon?: FrameIconName;
  /** A 6px dot in the pill's own colour before the words (Withdraw board). */
  dot?: boolean;
  /**
   * A board's own fill and ink, used instead of the tone's token pair where
   * the board draws a colour no token carries (the Withdraw board's Rejected
   * and Awaiting details). The tone still names the state's family.
   */
  toneClass?: string;
  /** The member board's slimmer pill: 1px by 7px inside, 18px tall. */
  slim?: boolean;
};

/**
 * States that are happening right now. With the `motion-extras` piece on
 * (the owner's review, 6 Dec 2026, item D) their pill carries a dot with a soft pulse,
 * the customer app's current-step ring, so a live row stands out in a list.
 */
export const LIVE_NOW: ReadonlySet<StatusName> = new Set<StatusName>([
  "Live",
  "Running",
  "Showing",
]);

/** The pulsing ring's class: the `ggc-live-pulse` keyframes in globals.css. */
export const LIVE_PULSE = "ggc-live-pulse";

const PILL =
  "inline-flex w-fit items-center whitespace-nowrap rounded-ggc-pill text-ggc-caption font-medium";

/**
 * The StatusPill card: one state in words on its token pair, with an optional
 * caption line 2px under it. Static: no hover or pressed look.
 */
export default function StatusPill(props: Props) {
  const { sub, dot = false, icon, toneClass, slim = false } = props;
  const label = props.status ?? props.label;
  const tone = props.status ? STATUS_TONES[props.status] : props.tone;
  const pulse =
    props.status !== undefined &&
    LIVE_NOW.has(props.status) &&
    isAdminDesignMixOn("motion-extras");
  const pill = (
    <span
      className={`${PILL} ${slim ? "px-[7px] py-px" : "px-2 py-0.5"} ${dot || pulse ? "gap-1.5" : icon ? "gap-1" : ""} ${toneClass ?? STATUS_TONE_CLASSES[tone]}`}
    >
      {pulse ? (
        <span aria-hidden="true" className="relative h-1.5 w-1.5 shrink-0">
          <span
            className={`rounded-ggc-pill absolute inset-0 bg-current ${LIVE_PULSE}`}
          />
          <span className="rounded-ggc-pill absolute inset-0 bg-current" />
        </span>
      ) : dot ? (
        <span
          aria-hidden="true"
          className="rounded-ggc-pill h-1.5 w-1.5 shrink-0 bg-current"
        />
      ) : null}
      {icon ? <FrameIcon name={icon} size={12} /> : null}
      {label}
    </span>
  );
  if (sub === undefined || sub === null || sub === "") return pill;
  return (
    <span
      className={`inline-flex min-w-0 flex-col items-start ${dot ? "gap-1" : "gap-0.5"}`}
    >
      {pill}
      <span
        className={`text-ggc-caption tabular-nums ${dot ? "text-ggc-ink-muted" : "text-ggc-ink-faint"}`}
      >
        {sub}
      </span>
    </span>
  );
}
