import { BrandedLayout } from './branded-layout';
import { BodyHeading, BodyText, CodeBox, FineText } from './ui';

type Props = {
  logoUrl: string;
  otp: string;
};

type MyCashbackLinkOtpProps = {
  logoUrl: string;
  otp: string;
  userHint: string;
  /** The sender's code lifetime, from its expiry constant (#5722). */
  validForMinutes: number;
};

/** Admin MyCashback balance-link OTP. Must not reuse OtpEmail (that one says never share with staff). */
export function MyCashbackLinkOtpEmail({
  logoUrl,
  otp,
  userHint,
  validForMinutes,
}: MyCashbackLinkOtpProps) {
  return (
    <BrandedLayout
      logoUrl={logoUrl}
      previewText="MyCashback link verification code"
      locale="en"
      tag="Link"
    >
      <BodyHeading>MyCashback link code</BodyHeading>
      <BodyText>
        A GoGoCash operator asked to attach your MyCashback balance to GoGoCash
        account {userHint}. Give this code to that operator.{' '}
        {`It is valid for ${validForMinutes} minutes.`}
      </BodyText>
      <CodeBox code={otp} />
      <FineText>
        If no GoGoCash operator contacted you about linking MyCashback, ignore
        this email. No balance is moved until the operator enters this code.
      </FineText>
    </BrandedLayout>
  );
}

type OtpEmailProps = Props & {
  /** The calling flow's code lifetime (#5722): 5 for sign-up, 10 for the others. */
  validForMinutes: number;
};

/** Email-verification OTP (English) — the LINE-signup / contact-verification flow. */
export function OtpEmail({ logoUrl, otp, validForMinutes }: OtpEmailProps) {
  return (
    <BrandedLayout
      logoUrl={logoUrl}
      previewText="Your GoGoCash verification code"
      locale="en"
      tag="Verify"
    >
      <BodyHeading>Here's your verification code</BodyHeading>
      <BodyText>
        Enter this code to confirm your email address and keep your account
        secure.
      </BodyText>
      <CodeBox code={otp} />
      <BodyText>
        {`This code expires in ${validForMinutes} minutes. For your security, never share it with anyone — not even GoGoCash staff.`}
      </BodyText>
      <FineText>
        Didn't request this? You can safely ignore this email; no changes will
        be made to your account.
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
      <FineText>
        หากคุณไม่ได้เป็นผู้ขอรหัสนี้ สามารถเพิกเฉยอีเมลฉบับนี้ได้
      </FineText>
    </BrandedLayout>
  );
}
