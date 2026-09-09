/**
 * Portable GoGoCash brand primitives.
 *
 * Keep this module free of React, React Native, DOM APIs, and runtime environment
 * reads. Each surface maps these values into its own styling system.
 */
export const brandColors = {
  primary: "#00CC99",
  primaryDark: "#00AA80",
  primarySoft: "#D8F8EF",
  accent: "#005D46",
  accentSoft: "#007D5E",
  white: "#FFFFFF",
  ink: "#3B3B3B",
  muted: "#7F7F7F",
  textSoft: "#989898",
  // Owner call 2026-08-12: one step darker than #F6F6F6, which sat 1.08:1 from
  // the white card surface. Kept in lockstep with apps/app's lightColors —
  // brand-palette-equality asserts the two never drift.
  background: "#F1F1F1",
  card: "#FFFFFF",
  field: "#FFFFFF",
  fieldMuted: "#FAFAFA",
  border: "#E4E4E4",
  borderStrong: "#D8E2D9",
  link: "#0064D6",
  danger: "#CD0D0D",
  warningSoft: "#FFF7E6",
  dark: {
    background: "#0F1110",
    border: "#2A302E",
    borderStrong: "#3A4541",
    card: "#1A1F1D",
    field: "#121615",
    fieldMuted: "#161B19",
    ink: "#E8ECEA",
    muted: "#9AA3A0",
    link: "#5B9BFF",
    primary: "#00CC99",
    primaryDark: "#33D9AD",
    primarySoft: "#0D3D32",
    accent: "#5EEAD4",
    accentSoft: "#2DD4AA",
    textSoft: "#6B7572",
    warningSoft: "#3D3520",
    danger: "#F87171",
  },
} as const;

export const brandTypography = {
  familyName: "DM Sans",
  thaiFamilyName: "Anuphan",
  webFamily: '"DM Sans", Anuphan, system-ui, sans-serif',
  webThaiFamily: 'Anuphan, "DM Sans", system-ui, sans-serif',
  scale: {
    caption: 12,
    label: 14,
    action: 15,
    body: 15,
    title: 20,
    sectionTitle: 26,
    headline: 28,
    pageTitle: 32,
  },
  lineHeight: {
    caption: 16,
    label: 20,
    action: 20,
    body: 23,
    title: 28,
    pageTitle: 40,
  },
  weight: {
    body: "400",
    label: "500",
    title: "600",
    action: "700",
    sectionTitle: "800",
  },
} as const;

export const brandSpacing = {
  xs: 6,
  sm: 10,
  md: 16,
  lg: 24,
  xl: 32,
  section: 40,
  shell: 56,
} as const;

export const brandRadii = {
  sm: 8,
  md: 16,
  lg: 24,
  xl: 24,
  chip: 999,
} as const;

export const brandBreakpoints = {
  mobile: 0,
  tablet: 768,
  desktop: 1024,
  wide: 1440,
} as const;

/** Dual-pane / foldable window layout tokens — mirrored in apps/app webDesignParity. */
export const brandWindowLayout = {
  dualPaneMinWidth: 840,
  dualPaneMinHeight: 500,
  expandedMinWidth: 1200,
  earlyRailMinHeight: 600,
  defaultListPaneWidth: 380,
} as const;

/**
 * Logical asset IDs are stable across renderers. `sourceHints` are intentionally
 * non-authoritative: Expo can require() its bundled PNG while Next can provide a
 * public/CDN asset without importing framework-specific modules into this package.
 */
export const brandAssets = {
  logoMark: {
    id: "gogocash-logo-mark",
    alt: "GoGoCash",
    sourceHints: {
      expo: "assets/nav/logo.png",
      web: "/icon.svg",
    },
  },
  questHeader: {
    id: "gogocash-quest-header",
    alt: "Quest",
    sourceHints: {
      expo: "assets/nav/quest-header.png",
      web: "/brand/quest-header.png",
    },
  },
  cloudflareLogo: {
    id: "cloudflare-logo",
    alt: "Cloudflare",
    sourceHints: {
      expo: "assets/branding/cloudflare-logo.png",
      web: "/brand/cloudflare-logo.png",
    },
  },
  lineOfficial: {
    id: "line-official",
    alt: "LINE Official Account",
    sourceHints: {
      expo: "assets/nav/line-official-fab.png",
    },
  },
} as const;

export const brandTokens = {
  colors: brandColors,
  typography: brandTypography,
  spacing: brandSpacing,
  radii: brandRadii,
  breakpoints: brandBreakpoints,
  windowLayout: brandWindowLayout,
} as const;
