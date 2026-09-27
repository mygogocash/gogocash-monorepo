import { memo, useId } from "react";
import { View } from "react-native";
import Svg, { Defs, LinearGradient, Path, Stop } from "react-native-svg";

import { toSvgStop } from "@mobile/components/gradientStop";

import type { ResolvedArt } from "./resolveServiceArt";
import { SERVICE_ART_GRADIENT_LINE, SERVICE_ART_VIEWBOX } from "./serviceArtShapes";

type ArtSvgProps = {
  readonly art: ResolvedArt;
  /** Size of the square art box, in dp. */
  readonly size: number;
  /** Prefix for this mount's gradient ids (letters only), e.g. "serviceArt". */
  readonly idPrefix: string;
  readonly testID?: string;
};

/*
 * Renders one resolved illustration of the flat-3D art language (service and
 * category sets) on the shared 48-unit grid. Decorative only: the surrounding
 * tile or card carries the label and accessibilityLabel, so the art is hidden
 * from assistive tech on every platform.
 */
function ArtSvgImpl({ art, size, idPrefix, testID }: ArtSvgProps) {
  // Unique per mount: on web every Svg shares one document, so a repeated
  // gradient id would make one tile's gradient paint all of them.
  const uid = `${idPrefix}${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const line = SERVICE_ART_GRADIENT_LINE;

  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      style={{ height: size, pointerEvents: "none", width: size }}
      testID={testID}
    >
      <Svg
        height={size}
        viewBox={`0 0 ${SERVICE_ART_VIEWBOX} ${SERVICE_ART_VIEWBOX}`}
        width={size}
      >
        <Defs>
          {art.gradients.map((gradient) => (
            <LinearGradient
              id={`${uid}${gradient.key}`}
              key={gradient.key}
              x1={line.x1}
              x2={line.x2}
              y1={line.y1}
              y2={line.y2}
            >
              <Stop offset="0" {...toSvgStop(gradient.from)} />
              <Stop offset="1" {...toSvgStop(gradient.to)} />
            </LinearGradient>
          ))}
        </Defs>
        {art.paths.map((path, index) => (
          <Path
            d={path.d}
            fill={
              path.fill.kind === "gradient"
                ? `url(#${uid}${path.fill.key})`
                : path.fill.color
            }
            fillOpacity={path.opacity}
            fillRule={path.evenOdd ? "evenodd" : "nonzero"}
            // Index keys are stable: each art's shape list is a constant.
            key={index}
            transform={path.transform}
          />
        ))}
      </Svg>
    </View>
  );
}

export const ArtSvg = memo(ArtSvgImpl);
