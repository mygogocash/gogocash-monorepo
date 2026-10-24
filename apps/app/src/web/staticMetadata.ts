// SPIKE (static rendering): per-route <head> for `web.output: "static"`.
// SDK 58 only puts `generateMetadata()` output into the exported HTML;
// `expo-router/head` tags are client-only after hydration.
import type { Metadata } from "expo-router/server";

// @ts-expect-error -- spike: plain .mjs copy shared with the post-export scripts
import { PUBLIC_PAGE_METADATA } from "../../scripts/webPublicContent.mjs";

const SITE_URL = (process.env.EXPO_PUBLIC_FRONTEND_URL || "https://gogocash.co").replace(/\/+$/, "");
const OG_IMAGE = "https://gogocash.co/home/og-overview.webp";

export function absoluteUrl(webPath: string): string {
  return webPath === "/" ? `${SITE_URL}/` : `${SITE_URL}${webPath}`;
}

export function pageMetadata(
  webPath: string,
  copy?: { title: string; description: string },
): Metadata {
  const page =
    copy ?? (PUBLIC_PAGE_METADATA as Record<string, { title: string; description: string }>)[webPath];
  if (!page) {
    throw new Error(`No public metadata for ${webPath}`);
  }
  const url = absoluteUrl(webPath);
  return {
    title: page.title,
    description: page.description,
    alternates: {
      canonical: url,
      languages: { th: url, en: url, "x-default": url },
    },
    openGraph: {
      title: page.title,
      description: page.description,
      url,
      siteName: "GoGoCash",
      type: "website",
      images: [{ url: OG_IMAGE, width: 1200, height: 630, alt: page.title }],
    },
    twitter: {
      card: "summary_large_image",
      title: page.title,
      description: page.description,
      images: [OG_IMAGE],
    },
  };
}

/** Private routes: neutral title, never indexed. */
export function privateMetadata(): Metadata {
  return { title: "GoGoCash", robots: { index: false, follow: false } };
}
