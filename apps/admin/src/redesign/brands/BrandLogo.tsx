import { RemoteOrBlobImage } from "@/components/common/RemoteOrBlobImage";
import { pathImage } from "@/utils/helper";

import { brandInitials } from "./brandsDisplay";

/** The board's letter tiles: one soft pair per brand, picked from its name. */
const TILES = [
  "bg-ggc-info-soft text-ggc-info",
  "bg-ggc-violet-soft text-ggc-violet",
  "bg-ggc-gold-soft text-ggc-gold",
  "bg-ggc-plus-soft text-ggc-plus",
  "bg-ggc-accent-soft text-ggc-accent-strong",
] as const;

function tileFor(name: string): string {
  let sum = 0;
  for (const char of name) sum = (sum + (char.codePointAt(0) ?? 0)) % 997;
  return TILES[sum % TILES.length];
}

/**
 * A brand's square logo on a 40px tile with a hairline, or its initials on a
 * soft tile when it has no logo yet. Decorative: the name sits next to it.
 * The image fills the tile's inside (38px, inside the hairline) on both axes:
 * sized at the tile's own 40px, the image's `max-width: 100%` trimmed only its
 * width, and Next warned that one side was changed and not the other (#5705).
 */
export default function BrandLogo({
  name,
  logo,
}: {
  name: string;
  logo: string;
}) {
  const src = logo ? pathImage(logo) : "";
  const box =
    "rounded-ggc-lg border-ggc-line flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden border";
  if (src) {
    return (
      <span aria-hidden="true" className={`${box} bg-ggc-surface`}>
        <RemoteOrBlobImage
          src={src}
          alt=""
          width={40}
          height={40}
          className="h-full w-full object-contain"
        />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className={`${box} text-ggc-caption font-bold ${tileFor(name)}`}
    >
      {brandInitials(name)}
    </span>
  );
}
