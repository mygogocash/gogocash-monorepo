/**
 * The root HTML document of the static web export (#4020).
 *
 * Expo Router renders it in Node, once per route, when `npm run export:web`
 * runs with EXPO_WEB_OUTPUT=static (app.config.js). It never reaches the
 * client bundle or the native apps: expo-router's route context skips
 * `+html`. The default single-page export does not read it either; that build
 * keeps public/index.html.
 *
 * It carries public/index.html's site-wide head and both inline scripts from
 * src/web/indexHtmlInline.ts, so their CSP pins in nginx.conf.template hold
 * (web-csp.test.ts). Title, description, canonical and social tags differ per
 * route and come from each route (slice 2 of
 * docs/superpowers/plans/2026-10-24-web-static-rendering.md). The noscript
 * notice stays in the single-page shell only: a rendered page reads without
 * JavaScript.
 */
import { useServerDocumentContext } from "expo-router/html";
import type { PropsWithChildren } from "react";

import {
  EXPO_RESET_STYLE,
  JSON_LD_SCRIPT,
  LINE_AUTH_RETURN_SCRIPT,
} from "@mobile/web/indexHtmlInline";

export default function RootDocument({ children }: PropsWithChildren) {
  // Expo's export (the streaming renderer of @expo/cli 58.1.19) hands over its
  // head and body nodes here: the react-native-web styles and every script
  // tag. A page that drops them ships unstyled and never loads the app.
  const { htmlAttributes, bodyAttributes, headNodes, bodyNodes } =
    useServerDocumentContext();

  return (
    <html lang="th" {...htmlAttributes}>
      <head>
        <meta charSet="utf-8" />
        <meta httpEquiv="X-UA-Compatible" content="IE=edge" />
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1, shrink-to-fit=no"
        />
        {/* design-ok: browser chrome colour; the same literal as public/index.html and site.webmanifest's theme_color, which no theme token holds. */}
        <meta name="theme-color" content="#00B14F" />
        <meta name="color-scheme" content="light dark" />
        <meta name="application-name" content="GoGoCash" />
        <meta name="apple-mobile-web-app-title" content="GoGoCash" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="default" />
        <meta property="og:site_name" content="GoGoCash" />
        <meta property="og:locale" content="th_TH" />
        <meta property="og:locale:alternate" content="en_US" />
        <link rel="icon" href="/favicon.ico" sizes="any" />
        <link rel="shortcut icon" href="/favicon.ico" />
        <link rel="icon" type="image/png" sizes="16x16" href="/favicon-16x16.png" />
        <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png" />
        <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />
        <link rel="manifest" href="/site.webmanifest" />
        <link rel="alternate" type="application/rss+xml" title="GoGoCash" href="/rss.xml" />
        <link rel="describedby" type="text/plain" title="llms.txt" href="/llms.txt" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link
          href="https://fonts.googleapis.com/css2?family=Anuphan:wght@400;500;600;700&family=DM+Sans:wght@400;500;600;700;800;900&display=swap"
          rel="stylesheet"
        />
        {/* AdSense site verification; same publisher id as public/index.html. */}
        <meta name="google-adsense-account" content="ca-pub-5764948750549562" />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON_LD_SCRIPT }}
        />
        <style id="expo-reset" dangerouslySetInnerHTML={{ __html: EXPO_RESET_STYLE }} />
        {headNodes}
      </head>
      <body {...bodyAttributes}>
        {/* Must run before the app loads, as in public/index.html. */}
        <script dangerouslySetInnerHTML={{ __html: LINE_AUTH_RETURN_SCRIPT }} />
        {children}
        {bodyNodes}
      </body>
    </html>
  );
}
