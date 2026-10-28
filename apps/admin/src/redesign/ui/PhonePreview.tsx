import type { ReactNode } from "react";

export type PhonePreviewProps = {
  /** Names the preview for screen readers: "Home screen preview, Thailand". */
  label: string;
  /** The app screen, drawn at the phone's size. Pop-ups and the bubble sit over it with absolute positions. */
  children: ReactNode;
};

/**
 * The PhonePreview card: the member app's screen at a fixed phone size,
 * 390 × 844 CSS px (the phone width the app's own tests use), inside a 12px
 * ink bezel. The screen clips what does not fit and is the positioning box
 * for pop-ups and the floating bubble. The screen is inert: the children are
 * a static picture, so a link or button drawn inside it cannot take focus or
 * a click.
 */
export default function PhonePreview({ label, children }: PhonePreviewProps) {
  return (
    <figure
      aria-label={label}
      className="bg-ggc-ink m-0 inline-flex shrink-0 rounded-[48px] p-3"
    >
      <div
        inert
        className="bg-ggc-surface relative h-[844px] w-[390px] overflow-hidden rounded-[36px]"
      >
        {children}
      </div>
    </figure>
  );
}
