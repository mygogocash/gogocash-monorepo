// SPIKE (static rendering): the root HTML document for `web.output: "static"`.
// Runs only in Node during `expo export`; replaces public/index.html as the
// template. Carries the site-wide <head> that public/index.html authored, and
// the two inline scripts byte-for-byte so their CSP sha256 pins still match.
import { useServerDocumentContext } from "expo-router/html";
import type { PropsWithChildren } from "react";

import {
  EXPO_RESET_STYLE,
  JSON_LD_SCRIPT,
  LINE_AUTH_RETURN_SCRIPT,
} from "@mobile/web/indexHtmlInline";

export default function Root({ children }: PropsWithChildren) {
  const { headNodes, bodyNodes, htmlAttributes, bodyAttributes } =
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
        <meta name="google-adsense-account" content="ca-pub-5764948750549562" />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON_LD_SCRIPT }}
        />
        <style id="expo-reset" dangerouslySetInnerHTML={{ __html: EXPO_RESET_STYLE }} />
        {headNodes}
      </head>
      <body {...bodyAttributes}>
        <script dangerouslySetInnerHTML={{ __html: LINE_AUTH_RETURN_SCRIPT }} />
        {children}
        {bodyNodes}
      </body>
    </html>
  );
}
