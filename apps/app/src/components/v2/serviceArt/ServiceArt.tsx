import { memo, useMemo } from "react";

import { ArtSvg } from "./ArtSvg";
import { resolveServiceArt } from "./resolveServiceArt";

type ServiceArtProps = {
  readonly id: string;
  /** Size of the square art box, in dp. */
  readonly size: number;
  /** Neutral silhouette without the gold accent ("Soon" tiles). */
  readonly disabled?: boolean;
};

/*
 * Colourful flat-3D illustration for a v2 service tile (Gojek-pattern art).
 * Decorative only: the tile's label and accessibilityLabel carry the meaning,
 * so the art is hidden from assistive tech on every platform (see ArtSvg).
 */
function ServiceArtImpl({ id, size, disabled = false }: ServiceArtProps) {
  const art = useMemo(() => resolveServiceArt(id, { disabled }), [id, disabled]);

  return (
    <ArtSvg
      art={art}
      idPrefix="serviceArt"
      size={size}
      testID={`service-art-${art.artId}${disabled ? "-disabled" : ""}`}
    />
  );
}

export const ServiceArt = memo(ServiceArtImpl);
