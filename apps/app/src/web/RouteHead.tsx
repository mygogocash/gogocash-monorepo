// SPIKE (static rendering): per-route <head> through expo-router/head.
// With expo-router 58.0.17 / @expo/cli 58.1.6, `expo export` renders static
// pages with getStaticContent (renderToString + react-helmet), so <Head> tags
// DO land in the exported HTML and `generateMetadata()` is NOT called (the
// export path passes no metadata). The SDK 58 docs describe the streaming
// renderer instead; keep both until the installed CLI matches the docs.
import Head from "expo-router/head";

import { absoluteUrl } from "@mobile/web/staticMetadata";

export function RouteHead({
  description,
  noindex = false,
  title,
  webPath,
}: {
  description: string;
  noindex?: boolean;
  title: string;
  webPath: string;
}) {
  const url = absoluteUrl(webPath);
  return (
    <Head>
      <title>{title}</title>
      <meta name="description" content={description} />
      <link rel="canonical" href={url} />
      <link rel="alternate" hrefLang="th" href={url} />
      <link rel="alternate" hrefLang="en" href={url} />
      <link rel="alternate" hrefLang="x-default" href={url} />
      <meta property="og:title" content={title} />
      <meta property="og:description" content={description} />
      <meta property="og:url" content={url} />
      <meta property="og:type" content="website" />
      <meta property="og:image" content="https://gogocash.co/home/og-overview.webp" />
      <meta name="twitter:card" content="summary_large_image" />
      <meta name="twitter:title" content={title} />
      <meta name="twitter:description" content={description} />
      {noindex ? <meta name="robots" content="noindex, nofollow" /> : null}
    </Head>
  );
}
