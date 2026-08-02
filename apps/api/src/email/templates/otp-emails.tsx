import { BrandedLayout } from './branded-layout';
import { BodyHeading, BodyText, CodeBox, FineText } from './ui';

type Props = {
  logoUrl: string;
  otp: string;
};

/** Email-verification OTP (English) — the LINE-signup / contact-verification flow. */
export function OtpEmail({ logoUrl, otp }: Props) {
  return (
    <BrandedLayout
      logoUrl={logoUrl}
      previewText="Your GoGoCash verification code"
      locale="en"
      tag="Verify"
    >
      <BodyHeading>Here's your verification code</BodyHeading>
      <BodyText>
        Enter this code to confirm your email address and keep your account secure.
      </BodyText>
      <CodeBox code={otp} />
      <BodyText>
        This code expires in 5 minutes. For your security, never share it with
        anyone — not even GoGoCash staff.
      </BodyText>
      <FineText>
        Didn't request this? You can safely ignore this email; no changes will be
        made to your account.
      </FineText>
    </BrandedLayout>
  );
}

/** Login OTP (Thai) — the legacy /send-otp flow, Anuphan typeface. */
export function LoginOtpEmail({ logoUrl, otp }: Props) {
  return (
    <BrandedLayout
      logoUrl={logoUrl}
      previewText="รหัสยืนยันการเข้าสู่ระบบ GoGoCash"
      locale="th"
      tag="OTP"
    >
      <BodyHeading>รหัสเข้าสู่ระบบของคุณ</BodyHeading>
      <BodyText>กรอกรหัสนี้เพื่อเข้าสู่ระบบ GoGoCash อย่างปลอดภัย</BodyText>
      <CodeBox code={otp} />
      <BodyText>
        รหัสนี้จะหมดอายุใน 5 นาที เพื่อความปลอดภัย อย่าเปิดเผยรหัสนี้กับผู้อื่น
      </BodyText>
      <FineText>หากคุณไม่ได้เป็นผู้ขอรหัสนี้ สามารถเพิกเฉยอีเมลฉบับนี้ได้</FineText>
    </BrandedLayout>
  );
}
