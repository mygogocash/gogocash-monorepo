/**
 * The languages every server-written support message is written in: the
 * LINE reply-ack, the in-app auto-replies and closed line, the support-hours
 * label and the wake push.
 *
 * Owner decision 2026-09-27: support is English and Thai only for now, and
 * text only. A member whose locale is anything else (today `vi`) reads
 * English. The app's own UI translations are not affected.
 *
 * The copy tables stay keyed by locale, so a language comes back by adding it
 * here after a native review: TypeScript then requires that language in every
 * support copy table.
 */
const SUPPORT_COPY_LOCALES = ['en', 'th'] as const;

export type SupportCopyLocale = (typeof SUPPORT_COPY_LOCALES)[number];

/** The support copy language for a member or device locale; English otherwise. */
export function supportCopyLocale(
  locale: string | null | undefined,
): SupportCopyLocale {
  const known: readonly string[] = SUPPORT_COPY_LOCALES;
  return typeof locale === 'string' && known.includes(locale)
    ? (locale as SupportCopyLocale)
    : 'en';
}
