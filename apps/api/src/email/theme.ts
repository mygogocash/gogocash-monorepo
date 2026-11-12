/**
 * Brand design tokens for transactional email, mirrored from the customer app
 * palette (apps/app/src/theme/colorPalettes.ts) and the approved email review.
 *
 * Two greens, two jobs:
 *  - `brand` (#00B14F, marketing green) = IDENTITY: logo mark + masthead rule.
 *  - `mint`  (#00CC99, app mint)        = ACTION: CTA buttons + highlights.
 *  - `green` (#005D46, deep green)      = text/heading accent.
 * Admin mail reuses the same shell with a graphite identity so internal
 * messages read distinctly.
 */
export type BrandVariant = 'member' | 'admin';
export type EmailLocale = 'en' | 'th';

export const emailTheme = {
  color: {
    brand: '#00B14F',
    brandStrong: '#009243',
    mint: '#00CC99',
    mintDark: '#00AA80',
    green: '#005D46',
    greenSoft: '#007D5E',
    mintSoft: '#D8F8EF',
    mintBorder: '#B7E7DB',
    ink: '#3B3B3B',
    // The two text greys read at WCAG AA (4.5:1) or better on the card and on
    // the footer surface (#5725 4.1a; theme.spec.ts measures both). They were
    // #7F7F7F (4.00:1) and #989898 (2.83:1). White on `mint` is the one pair
    // under the floor on purpose (R08, owner call).
    muted: '#666666',
    soft: '#737373',
    card: '#FFFFFF',
    // The footer's own, slightly off-white, surface.
    footer: '#FCFDFC',
    line: '#E9ECEB',
    bg: '#F6F6F6',
    danger: '#CD0D0D',
    white: '#FFFFFF',
    // Admin graphite variant
    graphite: '#33474F',
    graphiteSoft: '#EDF1F2',
  },
  radius: {
    sm: '8px',
    md: '16px',
    lg: '18px',
    pill: '999px',
  },
  space: {
    xs: '6px',
    sm: '10px',
    md: '16px',
    lg: '24px',
    xl: '28px',
  },
  // Email clients (Gmail especially) strip @font-face, so these must degrade
  // gracefully. Thai renders in the client's native Thai font; the Latin brand
  // wordmark still reads on-brand via the system geometric sans.
  font: {
    sans: "'DM Sans', system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
    thai: "'Anuphan', 'Leelawadee UI', 'Tahoma', system-ui, -apple-system, sans-serif",
  },
  maxWidth: '520px',
} as const;

/** Identity accent for the masthead rule + logo mark, per variant. */
export function accentFor(variant: BrandVariant): string {
  return variant === 'admin'
    ? emailTheme.color.graphite
    : emailTheme.color.brand;
}

/** Font stack for the given locale. */
export function fontFor(locale: EmailLocale): string {
  return locale === 'th' ? emailTheme.font.thai : emailTheme.font.sans;
}
