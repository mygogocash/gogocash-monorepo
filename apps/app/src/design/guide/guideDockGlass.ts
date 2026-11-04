import type { ViewStyle } from "react-native";

/** The drawing's glass: white 52% over a blur, a light rim and a soft drop shadow. */
const GLASS = {
  backdropFilter: "blur(18px) saturate(150%)",
  backgroundColor: "rgba(255, 255, 255, 0.52)",
  borderColor: "rgba(255, 255, 255, 0.55)",
  boxShadow: "0px 8px 26px rgba(0, 0, 0, 0.4), inset 0px 1px 0px rgba(255, 255, 255, 0.16)",
} as unknown as ViewStyle;
/** The same glass at night: the dark card colour, a hairline edge, so it never reads as a grey slab on a dark page. */
const GLASS_DARK = {
  backdropFilter: "blur(18px) saturate(150%)",
  backgroundColor: "rgba(26, 31, 29, 0.72)",
  borderColor: "rgba(255, 255, 255, 0.08)",
  boxShadow: "0px 8px 26px rgba(0, 0, 0, 0.6), inset 0px 1px 0px rgba(255, 255, 255, 0.06)",
} as unknown as ViewStyle;
/*
 * In the app: React Native has no backdrop-filter, so the 52% tint alone let the page's
 * own text read straight through the dock (device review, 2026-10-23). A near-solid
 * surface keeps the rim and shadow and costs nothing per frame, where a live blur would
 * re-render on every scroll.
 */
const SURFACE = { ...withoutBlur(GLASS), backgroundColor: "rgba(255, 255, 255, 0.94)" } as ViewStyle;
const SURFACE_DARK = { ...withoutBlur(GLASS_DARK), backgroundColor: "rgba(26, 31, 29, 0.94)" } as ViewStyle;

function withoutBlur(style: ViewStyle): ViewStyle {
  const { backdropFilter: _blur, ...rest } = style as ViewStyle & { backdropFilter?: string };
  return rest;
}

/** The dock's surface: the drawing's glass where the platform can blur behind a view (the web), a near-solid one where it cannot. */
export function guideDockGlass(platform: string, dark: boolean): ViewStyle {
  if (platform === "web") return dark ? GLASS_DARK : GLASS;
  return dark ? SURFACE_DARK : SURFACE;
}
