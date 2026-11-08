"use client";

import type { ReactNode } from "react";

import { FrameIcon } from "../frame/frameIcons";
import {
  focusedByKeyboard,
  revealInStrip,
  STRIP_ITEM_FOCUS,
  STRIP_SCROLL,
  useStripEdges,
} from "../ui/phoneStrip";
import type { PayoutKind } from "./withdrawModel";

/**
 * The method colours the Withdraw board draws (Option2): bank transfer in
 * ink, PromptPay in info blue, crypto in the brand green.
 */
// design-ok: #00AA80 is the board's crypto swatch; no token carries it.
// dark-ok: #00AA80 reads 5.6:1 on the dark surface, above the 3:1 a swatch needs.
const METHOD_FILL: Record<PayoutKind, string> = {
  bank: "bg-ggc-ink",
  promptpay: "bg-ggc-info",
  crypto: "bg-[#00AA80]",
};

type Opens = {
  /** What a press does; the frame's accessible name. */
  label: string;
  onOpen: () => void;
};

type Total = Opens & {
  title: string;
  value: ReactNode;
  unit: string;
  /** The THB line under the number: "≈ 7,095.00 THB to transfer". */
  total?: string;
};

type Props = {
  pending: Total & { oldest?: string };
  transferred: Total & {
    barLabel: string;
    segments: readonly { key: PayoutKind; value: number }[];
  };
  methods: readonly (Total & { key: PayoutKind; pct?: string })[];
};

const FRAME =
  "font-ggc rounded-ggc-2xl border-ggc-line bg-ggc-surface text-ggc-ink flex min-w-0 cursor-pointer border text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

function NumberLine({
  value,
  unit,
  large,
}: {
  value: ReactNode;
  unit: string;
  large: boolean;
}) {
  // flex-wrap: in a half-width phone frame a long count puts its unit on the
  // next line instead of running past the frame (#5707 round 1, L3).
  return (
    <span className="flex flex-wrap items-baseline gap-1.5">
      <span
        className={`${large ? "text-ggc-stat-large" : "text-ggc-stat"} font-bold`}
      >
        {value}
      </span>
      <span className="text-ggc-ink-muted">{unit}</span>
    </span>
  );
}

function TotalLine({ text }: { text?: string }) {
  return text ? (
    <span className="text-ggc-caption text-ggc-ink-faint">{text}</span>
  ) : null;
}

/**
 * The Withdraw board's frames: Pending and Transferred, two to a row, then
 * one frame per payout method. Every frame opens its filtered view. Below
 * 768px the frames are compact: Pending and Transferred side by side and the
 * methods one sideways-scrolling strip, so the list starts in the first
 * screen (#5707, ux-audit item 23). The strip fades only an end that hides
 * more frames, a frame's focus ring sits inside it there, since the strip
 * clips its content at the top and bottom, and a frame that takes keyboard
 * focus scrolls clear of the fades (`ui/phoneStrip.ts`).
 */
export default function WithdrawTotals({
  pending,
  transferred,
  methods,
}: Props) {
  const { stripRef, measure, edges } = useStripEdges<HTMLDivElement>();
  const sum = transferred.segments.reduce(
    (total, segment) => total + Math.max(0, segment.value),
    0,
  );
  return (
    <div className="flex flex-col gap-4 max-md:gap-2">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-4 max-md:grid-cols-2 max-md:gap-2">
        <button
          type="button"
          aria-label={pending.label}
          title={pending.label}
          onClick={pending.onOpen}
          className={`${FRAME} flex-col gap-1.5 px-6 py-5 max-md:gap-1 max-md:px-3 max-md:py-3`}
        >
          <span className="text-ggc-ink-muted">{pending.title}</span>
          <NumberLine value={pending.value} unit={pending.unit} large />
          <TotalLine text={pending.total} />
          {pending.oldest ? (
            <span className="text-ggc-caption text-ggc-warning mt-2 flex items-center gap-1.5">
              <FrameIcon name="clock" size={14} strokeWidth={2} />
              {pending.oldest}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          aria-label={transferred.label}
          title={transferred.label}
          onClick={transferred.onOpen}
          className={`${FRAME} flex-col gap-1.5 px-6 py-5 max-md:gap-1 max-md:px-3 max-md:py-3`}
        >
          <span className="text-ggc-ink-muted">{transferred.title}</span>
          <NumberLine value={transferred.value} unit={transferred.unit} large />
          <TotalLine text={transferred.total} />
          <span
            role="img"
            aria-label={transferred.barLabel}
            className="rounded-ggc-pill mt-2.5 flex h-2 w-full gap-0.5 overflow-hidden"
          >
            {sum > 0
              ? transferred.segments.map((segment) =>
                  segment.value > 0 ? (
                    <span
                      key={segment.key}
                      className={METHOD_FILL[segment.key]}
                      style={{ width: `${(segment.value / sum) * 100}%` }}
                    />
                  ) : null,
                )
              : null}
          </span>
        </button>
      </div>
      <div
        ref={stripRef}
        data-edges={edges}
        onScroll={measure}
        className={`grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-4 max-md:flex max-md:gap-2 ${STRIP_SCROLL}`}
      >
        {methods.map((method) => (
          <button
            key={method.key}
            type="button"
            aria-label={method.label}
            title={method.label}
            onClick={method.onOpen}
            onFocus={(event) => {
              // Keyboard focus only: a press focuses on mousedown, and a
              // scroll before mouseup would move the frame from under the
              // finger (PR #5808 review round 2, M1). Tab to a frame past
              // either end brings it clear of the fades (round 3, L2).
              const strip = stripRef.current;
              const frame = event.currentTarget;
              if (strip && focusedByKeyboard(frame)) {
                revealInStrip(strip, frame);
              }
            }}
            className={`${FRAME} items-start gap-3 px-5 py-4 max-md:min-w-44 max-md:shrink-0 max-md:gap-2 max-md:px-3 max-md:py-3 ${STRIP_ITEM_FOCUS}`}
          >
            <span
              aria-hidden="true"
              className={`mt-[5px] h-2.5 w-2.5 shrink-0 rounded-[3px] ${METHOD_FILL[method.key]}`}
            />
            <span className="flex min-w-0 flex-auto flex-col gap-0.5">
              <span className="flex items-center gap-2">
                <span className="text-ggc-ink-muted">{method.title}</span>
                <span className="flex-auto" />
                {method.pct ? (
                  <span className="text-ggc-caption text-ggc-ink-muted">
                    {method.pct}
                  </span>
                ) : null}
              </span>
              <NumberLine
                value={method.value}
                unit={method.unit}
                large={false}
              />
              <TotalLine text={method.total} />
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
