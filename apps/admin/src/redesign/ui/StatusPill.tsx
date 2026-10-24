import type { ReactNode } from "react";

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
      /** Free text in sentence case, e.g. a partner source or "ploy.k · Approver". */
      label: string;
      tone: StatusTone;
      status?: never;
    }
) & {
  /** One caption fact under the pill: a date, "Not paid yet", a reason. */
  sub?: ReactNode;
};

const PILL =
  "inline-flex w-fit items-center whitespace-nowrap rounded-ggc-pill px-2 py-0.5 text-ggc-caption font-medium";

/**
 * The StatusPill card: one state in words on its token pair, with an optional
 * caption line 2px under it. Static: no hover or pressed look.
 */
export default function StatusPill(props: Props) {
  const { sub } = props;
  const label = props.status ?? props.label;
  const tone = props.status ? STATUS_TONES[props.status] : props.tone;
  const pill = (
    <span className={`${PILL} ${STATUS_TONE_CLASSES[tone]}`}>{label}</span>
  );
  if (sub === undefined || sub === null || sub === "") return pill;
  return (
    <span className="inline-flex min-w-0 flex-col items-start gap-0.5">
      {pill}
      <span className="text-ggc-caption text-ggc-ink-faint tabular-nums">
        {sub}
      </span>
    </span>
  );
}
