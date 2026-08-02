import { BrandedLayout } from './branded-layout';
import { BodyHeading, BodyText, CtaButton, FineText } from './ui';
import type { EmailLocale } from '../theme';

export type PdpaExportVariant = 'attachment' | 'link';

type Props = {
  logoUrl: string;
  locale: EmailLocale;
  variant: PdpaExportVariant;
  /** Signed download URL — required for the 'link' variant. */
  url?: string;
};

type Copy = {
  tag: string;
  preview: string;
  heading: string;
  attachmentBody: string;
  linkBody: string;
  cta: string;
  fine: string;
};

const COPY: Record<EmailLocale, Copy> = {
  en: {
    tag: 'Data export',
    preview: 'Your GoGoCash data export is ready',
    heading: 'Your data export is ready',
    attachmentBody: 'Your GoGoCash data export is attached to this email as a ZIP file.',
    linkBody:
      'Your export was too large to attach. Download it with the button below — the link expires in 24 hours.',
    cta: 'Download your data',
    fine: "If you didn't request this export, you can safely ignore this email.",
  },
  th: {
    tag: 'ส่งออกข้อมูล',
    preview: 'การส่งออกข้อมูล GoGoCash ของคุณพร้อมแล้ว',
    heading: 'ข้อมูลของคุณพร้อมแล้ว',
    attachmentBody: 'ไฟล์ ZIP การส่งออกข้อมูล GoGoCash ของคุณแนบมากับอีเมลนี้',
    linkBody:
      'ไฟล์ส่งออกมีขนาดใหญ่เกินไปที่จะแนบมา ดาวน์โหลดได้จากปุ่มด้านล่าง ลิงก์จะหมดอายุใน 24 ชั่วโมง',
    cta: 'ดาวน์โหลดข้อมูล',
    fine: 'หากคุณไม่ได้เป็นผู้ขอการส่งออกนี้ สามารถเพิกเฉยอีเมลฉบับนี้ได้',
  },
};

/** Branded PDPA data-export email (attachment or signed-link variant, EN/TH). */
export function PdpaExportEmail({ logoUrl, locale, variant, url }: Props) {
  const copy = COPY[locale];
  return (
    <BrandedLayout logoUrl={logoUrl} previewText={copy.preview} locale={locale} tag={copy.tag}>
      <BodyHeading>{copy.heading}</BodyHeading>
      <BodyText>{variant === 'link' ? copy.linkBody : copy.attachmentBody}</BodyText>
      {variant === 'link' && url ? <CtaButton href={url}>{copy.cta}</CtaButton> : null}
      <FineText>{copy.fine}</FineText>
    </BrandedLayout>
  );
}
