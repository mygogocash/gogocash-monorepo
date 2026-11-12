import { BrandedLayout } from './branded-layout';
import { BodyHeading, BodyText, FineText } from './ui';

/** Kept as a local union so email templates don't depend on the notification module. */
export type NotificationCategoryTag =
  | 'money'
  | 'rewards'
  | 'security'
  | 'welcome'
  | 'campaign';

/** The locales the notification copy catalog renders (packages/contracts user-locale). */
export type NotificationEmailLocale = 'en' | 'th' | 'vi';

type Props = {
  logoUrl: string;
  subject: string;
  lines: readonly string[];
  category: NotificationCategoryTag;
  /** Locale the body was rendered in. Defaults to English for legacy callers. */
  locale?: NotificationEmailLocale;
  /**
   * Fine print that replaces the shared opt-out line, for an email that is sent
   * whether or not the member switched email notifications on (the welcome).
   * Already in the body's language. Blank or absent keeps the shared line.
   */
  finePrint?: string;
};

const TAG: Record<NotificationEmailLocale, Record<NotificationCategoryTag, string>> = {
  en: {
    money: 'Account',
    rewards: 'Reward',
    security: 'Security',
    welcome: 'Welcome',
    campaign: 'GoGoCash',
  },
  th: {
    money: 'บัญชี',
    rewards: 'รางวัล',
    security: 'ความปลอดภัย',
    welcome: 'ยินดีต้อนรับ',
    campaign: 'GoGoCash',
  },
  vi: {
    money: 'Tài khoản',
    rewards: 'Phần thưởng',
    security: 'Bảo mật',
    welcome: 'Chào mừng',
    campaign: 'GoGoCash',
  },
};

const OPT_OUT: Record<NotificationEmailLocale, string> = {
  en: "You're receiving this because email notifications are on for your GoGoCash account. You can turn them off any time in Account settings.",
  th: 'คุณได้รับอีเมลนี้เพราะเปิดการแจ้งเตือนทางอีเมลไว้สำหรับบัญชี GoGoCash ของคุณ คุณสามารถปิดได้ทุกเมื่อที่การตั้งค่าบัญชี',
  vi: 'Bạn nhận được email này vì thông báo qua email đang được bật cho tài khoản GoGoCash của bạn. Bạn có thể tắt bất cứ lúc nào trong Cài đặt tài khoản.',
};

/**
 * The shared shell only carries `en`/`th` chrome (footer copy and the Thai font
 * stack). Vietnamese is Latin script, so it renders correctly on the default
 * font and borrows the English chrome — the body, tag, and opt-out line above
 * are still Vietnamese, and `<html lang>` says so while the borrowed footer
 * carries `lang="en"` (#5722). Widening `EmailLocale` is a separate change
 * that would touch every template's footer.
 */
function shellLocale(locale: NotificationEmailLocale) {
  return locale === 'th' ? 'th' : 'en';
}

/**
 * Branded transactional notification email. Body lines come straight from the
 * notification copy catalog; React escapes each on render, so this is the single
 * escaping boundary that replaced the catalog's hand-rolled escapeHtml.
 */
export function NotificationEmail({
  logoUrl,
  subject,
  lines,
  category,
  locale = 'en',
  finePrint,
}: Props) {
  return (
    <BrandedLayout
      logoUrl={logoUrl}
      previewText={subject}
      locale={shellLocale(locale)}
      lang={locale}
      tag={TAG[locale][category]}
    >
      <BodyHeading>{subject}</BodyHeading>
      {lines.map((line, i) => (
        <BodyText key={`line-${i}`}>{line}</BodyText>
      ))}
      <FineText>{finePrint?.trim() || OPT_OUT[locale]}</FineText>
    </BrandedLayout>
  );
}
