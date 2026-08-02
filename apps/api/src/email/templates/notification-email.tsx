import { BrandedLayout } from './branded-layout';
import { BodyHeading, BodyText, FineText } from './ui';

/** Kept as a local union so email templates don't depend on the notification module. */
export type NotificationCategoryTag = 'money' | 'rewards' | 'security';

type Props = {
  logoUrl: string;
  subject: string;
  lines: readonly string[];
  category: NotificationCategoryTag;
};

const TAG: Record<NotificationCategoryTag, string> = {
  money: 'Account',
  rewards: 'Reward',
  security: 'Security',
};

const OPT_OUT =
  "You're receiving this because email notifications are on for your GoGoCash account. You can turn them off any time in Account settings.";

/**
 * Branded transactional notification email. Body lines come straight from the
 * notification catalog; React escapes each on render, so this is the single
 * escaping boundary that replaced the catalog's hand-rolled escapeHtml.
 */
export function NotificationEmail({ logoUrl, subject, lines, category }: Props) {
  return (
    <BrandedLayout logoUrl={logoUrl} previewText={subject} locale="en" tag={TAG[category]}>
      <BodyHeading>{subject}</BodyHeading>
      {lines.map((line, i) => (
        <BodyText key={`line-${i}`}>{line}</BodyText>
      ))}
      <FineText>{OPT_OUT}</FineText>
    </BrandedLayout>
  );
}
