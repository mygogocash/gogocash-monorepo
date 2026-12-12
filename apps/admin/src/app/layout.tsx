import type { Metadata, Viewport } from "next";
import { DM_Sans, Geist, Geist_Mono, Outfit } from "next/font/google";
import Script from "next/script";
import "./globals.css";
import ClientProviders from "@/components/providers/ClientProviders";
import InternalMockBanner from "@/components/InternalMockBanner";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { getServerAdminSession } from "@/lib/getServerAdminSession";
import { loopoThemeAttrs } from "@/redesign/loopoTheme";
import { THEME_INIT_SCRIPT } from "@/lib/themeInitScript";

const outfit = Outfit({
  subsets: ["latin"],
});

/**
 * The customer app's own typeface. Admin uses Outfit everywhere else; the
 * coupon preview has to render in the face customers actually see, or its line
 * breaks and weight are a different design (owner, 2026-09-05).
 */
const dmSans = DM_Sans({
  subsets: ["latin"],
  variable: "--font-customer-app",
});

/**
 * The admin redesign's face: DM Sans with its optical-size axis, as the design
 * boards load it (opsz 9..40), so titles and captions take the same shapes and
 * widths as on the canvas. Kept apart from the coupon preview's face above.
 */
const ggcFace = DM_Sans({
  subsets: ["latin"],
  variable: "--font-ggc-face",
  axes: ["opsz"],
});

/**
 * The Loopo look's faces (`loopo` design-mix piece, src/redesign/loopoTheme.ts):
 * Geist and Geist Mono, as the Loopo kit sets them. Not preloaded: the files
 * download only on a page that draws in them, which is none while the look is
 * off.
 */
const loopoFace = Geist({
  subsets: ["latin"],
  variable: "--font-loopo-face",
  preload: false,
});
const loopoMono = Geist_Mono({
  subsets: ["latin"],
  variable: "--font-loopo-mono",
  preload: false,
});

export const metadata: Metadata = {
  // The title a route with none of its own (the root not-found page) gets,
  // so no tab is ever untitled (#5705 P1-8).
  title: "GoGoCash Admin",
  applicationName: "GoGoCash Admin",
  manifest: "/site.webmanifest",
  robots: { index: false, follow: false },
};

/** Mobile: readable scale, respect safe areas, allow pinch-zoom for accessibility. */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  viewportFit: "cover",
};

/**
 * Every admin route renders dynamically per request so `getServerAdminSession()`
 * can read request headers/cookies cleanly without Next.js classifying empty
 * `generateStaticParams()` detail routes as static and throwing HTTP 500
 * ("Page changed from static to dynamic at runtime").
 */
export const dynamic = "force-dynamic";

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // The top inset only reserves room for InternalMockBanner, which is
  // `fixed top-0` and renders nothing once a real API is configured. Keeping it
  // unconditional left 32px of dead space at the top of every page in
  // production. Published as a custom property so full-viewport layouts can
  // subtract it instead of stacking a second viewport height on top of it.
  const reservesMockBannerSpace = !isAdminApiConfigured(
    process.env.NEXT_PUBLIC_API_URL,
  );
  const topInset = reservesMockBannerSpace ? "2rem" : "0px";
  const initialSession = await getServerAdminSession();
  return (
    <html
      lang="en"
      className="min-h-full"
      suppressHydrationWarning
      {...loopoThemeAttrs()}
    >
      <head>
        {process.env.BUILD_FOR_FIREBASE === "1" ? (
          <meta name="gogocash-static-export" content="1" />
        ) : null}
      </head>
      <body
        className={`${outfit.className} ${dmSans.variable} ${ggcFace.variable} ${loopoFace.variable} ${loopoMono.variable} min-h-[100dvh] min-h-screen bg-white pt-[var(--app-top-inset)] dark:bg-gray-900`}
        style={{ "--app-top-inset": topInset } as React.CSSProperties}
        suppressHydrationWarning
      >
        <Script id="gogocash-theme-init" strategy="beforeInteractive">
          {THEME_INIT_SCRIPT}
        </Script>
        <InternalMockBanner />
        <ClientProviders session={initialSession}>{children}</ClientProviders>
      </body>
    </html>
  );
}
