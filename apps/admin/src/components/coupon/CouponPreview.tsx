"use client";

import { useEffect, useRef, useState } from "react";

import type { CouponRequestForm } from "@/types/coupon";
import { buildCouponPreviewLines } from "@/lib/couponPreviewLines";
import {
  COUPON_CARD_STYLE as S,
  COUPON_CARD_WIDTH,
} from "@/lib/couponCardStyle";

/**
 * What the customer will see, drawn from the fields as they are typed.
 *
 * The card is drawn at the phone's own size (375-wide screen, 343-wide card)
 * and the whole thing is scaled down to fit the column, so every proportion and
 * every line break is the one a customer gets — rather than a squeezed
 * re-layout that wraps differently. Pointing at it returns it to full size.
 *
 * Every number and colour comes from `couponCardStyle.ts`, which
 * `CouponPreview.parity.test.ts` checks against the phone app's own stylesheet.
 */
function Blank({ label }: { label: string }) {
  // dark-ok: the phone's card is white with dark ink in both app themes.
  return (
    <span style={{ color: "#B4B4B4", fontSize: 12, fontStyle: "italic" }}>
      {label}
    </span>
  );
}

/** Phosphor's ArrowRight at 18px, stroke 2 — the icon the card actually uses. */
function ArrowRight({ color, size }: { color: string; size: number }) {
  return (
    <svg
      aria-hidden="true"
      fill="none"
      height={size}
      stroke={color}
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={2}
      viewBox="0 0 24 24"
      width={size}
    >
      <line x1="4" x2="20" y1="12" y2="12" />
      <polyline points="14 6 20 12 14 18" />
    </svg>
  );
}

export default function CouponPreview({
  form,
  brandName,
}: {
  form: CouponRequestForm;
  brandName: string;
}) {
  const lines = buildCouponPreviewLines(form, brandName);
  const slotRef = useRef<HTMLDivElement | null>(null);
  const phoneRef = useRef<HTMLDivElement | null>(null);
  const [fit, setFit] = useState(1);
  const [naturalHeight, setNaturalHeight] = useState(0);
  const [zoomed, setZoomed] = useState(false);

  // The card is a fixed 375 wide; the column is not. Measure the column and
  // scale the whole card by the ratio between them, then reserve the height the
  // scaled card actually takes — a transform does not shrink the layout box.
  useEffect(() => {
    const slot = slotRef.current;
    const phone = phoneRef.current;
    if (!slot || !phone) return;
    const measure = () => {
      const available = slot.getBoundingClientRect().width;
      setFit(available > 0 ? Math.min(1, available / S.page.width) : 1);
      setNaturalHeight(phone.getBoundingClientRect().height);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(slot);
    observer.observe(phone);
    return () => observer.disconnect();
  }, []);

  const scale = zoomed ? 1 : fit;
  const text = {
    fontFamily: "var(--font-customer-app), system-ui, sans-serif",
    // The phone leaves line height at the font's own metric. Admin's global
    // stylesheet forces 1.5, which stretched the card vertically and is the one
    // thing a side-by-side measurement caught.
    lineHeight: "normal",
    margin: 0,
    textAlign: "center" as const,
  };

  return (
    <div className="w-full" data-testid="coupon-preview">
      <p className="mb-1 text-sm font-medium text-gray-700 dark:text-gray-300">
        CUSTOMER PREVIEW
      </p>
      <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">
        Exactly how this coupon reads on a phone. Greyed lines are not filled in
        yet. Point at it to see it full size.
      </p>

      <div
        className="relative"
        data-testid="coupon-preview-slot"
        ref={slotRef}
        style={{
          height: naturalHeight ? naturalHeight * fit : undefined,
          zIndex: zoomed ? 20 : undefined,
        }}
      >
        <div
          data-preview-scale={scale.toFixed(3)}
          data-testid="coupon-preview-phone"
          onMouseEnter={() => setZoomed(true)}
          onMouseLeave={() => setZoomed(false)}
          ref={phoneRef}
          style={{
            // dark-ok: this is the app's own page colour behind the card, which
            // is what makes the two notches read as bites out of its edges.
            background: S.page.background,
            borderRadius: 12,
            boxShadow: zoomed ? "0 12px 40px rgba(0,0,0,0.35)" : undefined,
            padding: `20px ${S.page.paddingX}px`,
            position: "absolute",
            // Anchored right: grown to full size the card expands leftwards over
            // the form, which is on screen. Anchored left it grew off the edge
            // of the window and was clipped.
            right: 0,
            top: 0,
            transform: `scale(${scale})`,
            transformOrigin: "top right",
            transition: "transform 160ms ease-out",
            width: S.page.width,
          }}
        >
          <div
            style={{
              alignItems: "center",
              background: S.body.background,
              borderRadius: S.body.radius,
              boxShadow: S.body.shadow,
              display: "flex",
              flexDirection: "column",
              gap: S.body.gap,
              padding: `${S.body.paddingTop}px ${S.body.paddingX}px ${S.body.paddingBottom}px`,
              width: COUPON_CARD_WIDTH,
            }}
          >
            <p
              data-testid="coupon-preview-brand"
              style={{
                ...text,
                color: S.brand.color,
                fontSize: S.brand.size,
                fontWeight: S.brand.weight,
              }}
            >
              {lines.brand ?? <Blank label="Brand name" />}
            </p>

            <p
              data-testid="coupon-preview-name"
              style={{
                ...text,
                color: S.name.color,
                fontSize: S.name.size,
                fontStyle: "italic",
                fontWeight: S.name.weight,
                letterSpacing: S.name.letterSpacing,
                textTransform: "uppercase",
              }}
            >
              {lines.name ?? <Blank label="Coupon name" />}
            </p>

            <div
              style={{
                alignSelf: "stretch",
                background: lines.headline ? S.band.background : "#D8D8D8",
                borderRadius: S.band.radius,
                padding: `${S.band.paddingY}px ${S.band.paddingX}px`,
                transform: `rotate(${S.band.rotate}deg)`,
              }}
            >
              <p
                data-testid="coupon-preview-headline"
                style={{
                  ...text,
                  color: S.headline.color,
                  fontSize: S.headline.size,
                  fontWeight: S.headline.weight,
                  // A child's rotation adds to its parent's on the phone, so
                  // +1 inside a -2 band is what renders as -1 on screen.
                  transform: `rotate(${S.headline.rotate}deg)`,
                }}
              >
                {lines.headline ?? <Blank label="Discount" />}
              </p>
            </div>

            <p
              data-testid="coupon-preview-conditions"
              style={{
                ...text,
                color: S.conditions.color,
                fontSize: S.conditions.size,
                lineHeight: `${S.conditions.lineHeight}px`,
              }}
            >
              {lines.conditions ?? <Blank label="Eligibility" />}
            </p>

            <p
              data-testid="coupon-preview-quantity"
              style={{
                ...text,
                color: S.quantity.color,
                fontSize: S.quantity.size,
                fontStyle: "italic",
                fontWeight: S.quantity.weight,
              }}
            >
              {lines.quantity ?? <Blank label="Quantity" />}
            </p>

            <p
              data-testid="coupon-preview-period"
              style={{
                ...text,
                color: S.period.color,
                fontSize: S.period.size,
                fontStyle: "italic",
              }}
            >
              {lines.period ?? <Blank label="End date" />}
            </p>

            <div
              data-testid="coupon-preview-perforation"
              style={{
                alignSelf: "stretch",
                borderTop: `1px dashed ${S.perforation.color}`,
                marginBottom: S.perforation.marginBottom,
                marginTop: S.perforation.marginTop,
                position: "relative",
              }}
            >
              <span
                style={{
                  background: S.notch.background,
                  borderRadius: 999,
                  height: S.notch.size,
                  left: -S.notch.offset,
                  position: "absolute",
                  top: S.notch.top,
                  width: S.notch.size,
                }}
              />
              <span
                style={{
                  background: S.notch.background,
                  borderRadius: 999,
                  height: S.notch.size,
                  position: "absolute",
                  right: -S.notch.offset,
                  top: S.notch.top,
                  width: S.notch.size,
                }}
              />
            </div>

            <div
              style={{
                alignItems: "center",
                alignSelf: "stretch",
                border: `1px solid ${S.pill.color}`,
                borderRadius: 999,
                display: "flex",
                gap: S.pill.gap,
                minHeight: S.pill.minHeight,
                paddingLeft: S.pill.paddingLeft,
                paddingRight: S.pill.paddingRight,
              }}
            >
              <span
                data-testid="coupon-preview-action"
                style={{
                  ...text,
                  color: S.label.color,
                  flex: 1,
                  fontSize: S.label.size,
                  fontWeight: S.label.weight,
                }}
              >
                {lines.action}
              </span>
              <span
                style={{
                  alignItems: "center",
                  background: S.arrow.background,
                  borderRadius: 999,
                  display: "flex",
                  flexShrink: 0,
                  height: S.arrow.size,
                  justifyContent: "center",
                  width: S.arrow.size,
                }}
              >
                <ArrowRight color={S.arrow.color} size={S.arrow.icon} />
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
