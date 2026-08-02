import { BrandedLayout } from './branded-layout';
import { BodyHeading, BodyText, CtaButton, DetailRows, FineText } from './ui';
import type { EmailLocale } from '../theme';

type Props = {
  logoUrl: string;
  locale: EmailLocale;
  /** Google Play closed-testing opt-in / join URL. */
  url: string;
  /** The tester's GoGoCash User ID — shown as a chip so bug reports are traceable. */
  userId: string;
  /** Play app version the cohort is onboarding onto (e.g. "0.3.1"). */
  appVersion: string;
};

type Copy = {
  tag: string;
  preview: string;
  heading: string;
  intro: string;
  /** Corrected #1156 reality: real balances, real (admin-reviewed) withdrawals. */
  realMoney: string;
  /** Corrected reality: Android-only closed testing, no iOS/TestFlight. */
  androidOnly: string;
  cta: string;
  bugTitle: string;
  bugBody: string;
  userIdLabel: string;
  appVersionLabel: string;
  fine: string;
};

const COPY: Record<EmailLocale, Copy> = {
  en: {
    tag: 'Closed beta',
    preview: "You're invited to the GoGoCash closed beta",
    heading: "You're in — welcome to the GoGoCash closed beta",
    intro:
      "You've been hand-picked for our invite-only closed test on Google Play. Tap below to join the closed test and install the app.",
    realMoney:
      'Heads up: this is the real app. Your balance is real money, and withdrawals are live — every payout is reviewed by our team before it goes out.',
    androidOnly:
      "Closed testing is Android-only for now — there's no iOS or TestFlight build yet.",
    cta: 'Join on Google Play',
    bugTitle: 'Found a bug?',
    bugBody:
      'That’s what beta is for. When you report one, include the User ID and app version below, plus repro steps: what you did, what you expected, and what actually happened.',
    userIdLabel: 'Your User ID',
    appVersionLabel: 'Play app version',
    fine: "You're receiving this because you were invited to test GoGoCash. If this wasn't meant for you, you can safely ignore this email.",
  },
  th: {
    tag: 'เบต้าแบบปิด',
    preview: 'คุณได้รับเชิญเข้าร่วมทดสอบ GoGoCash แบบปิด',
    heading: 'ยินดีต้อนรับสู่การทดสอบแบบปิดของ GoGoCash',
    intro:
      'คุณได้รับเชิญให้เข้าร่วมทดสอบแบบปิด (เฉพาะผู้ได้รับเชิญ) บน Google Play แตะปุ่มด้านล่างเพื่อเข้าร่วมการทดสอบและติดตั้งแอป',
    realMoney:
      'โปรดทราบ: นี่คือแอปตัวจริง ยอดเงินของคุณเป็นเงินจริง และการถอนเงินใช้งานได้จริง โดยทุกการจ่ายเงินจะได้รับการตรวจสอบโดยทีมงานก่อนโอน',
    androidOnly:
      'ขณะนี้การทดสอบแบบปิดรองรับเฉพาะ Android เท่านั้น ยังไม่มีเวอร์ชัน iOS หรือ TestFlight',
    cta: 'เข้าร่วมบน Google Play',
    bugTitle: 'พบข้อผิดพลาด?',
    bugBody:
      'นี่แหละคือเป้าหมายของการทดสอบ เมื่อแจ้งข้อผิดพลาด กรุณาระบุ User ID และเวอร์ชันแอปด้านล่าง พร้อมขั้นตอนการเกิดปัญหา: คุณทำอะไร คาดหวังผลอะไร และเกิดอะไรขึ้นจริง',
    userIdLabel: 'User ID ของคุณ',
    appVersionLabel: 'เวอร์ชันแอปบน Play',
    fine: 'คุณได้รับอีเมลนี้เพราะได้รับเชิญให้ทดสอบ GoGoCash หากอีเมลนี้ไม่ได้ส่งถึงคุณ สามารถเพิกเฉยอีเมลฉบับนี้ได้',
  },
};

/**
 * Branded closed-beta invite email (EN/TH). Onboards invited testers into the
 * #1156 Google Play *closed* test: invite-only, Android-only, and a real-money
 * app where balances and withdrawals are live (payouts are admin-reviewed).
 * Carries the bug-report brief — User ID chip, Play app version, repro steps.
 */
export function BetaInviteEmail({ logoUrl, locale, url, userId, appVersion }: Props) {
  const copy = COPY[locale];
  return (
    <BrandedLayout logoUrl={logoUrl} previewText={copy.preview} locale={locale} tag={copy.tag}>
      <BodyHeading>{copy.heading}</BodyHeading>
      <BodyText>{copy.intro}</BodyText>
      <BodyText>{copy.realMoney}</BodyText>
      <CtaButton href={url}>{copy.cta}</CtaButton>
      <BodyText>{copy.androidOnly}</BodyText>
      <BodyHeading>{copy.bugTitle}</BodyHeading>
      <BodyText>{copy.bugBody}</BodyText>
      <DetailRows
        rows={[
          { label: copy.userIdLabel, value: userId },
          { label: copy.appVersionLabel, value: appVersion },
        ]}
      />
      <FineText>{copy.fine}</FineText>
    </BrandedLayout>
  );
}
