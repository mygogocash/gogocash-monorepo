import { BrandedLayout } from './branded-layout';
import { BodyHeading, BodyText, CtaButton, DetailRows, FineText } from './ui';

type InviteProps = {
  logoUrl: string;
  role: string;
  url: string;
};

type ResetProps = {
  logoUrl: string;
  url: string;
};

/** Admin invitation email — graphite admin variant, English. */
export function AdminInviteEmail({ logoUrl, role, url }: InviteProps) {
  return (
    <BrandedLayout
      logoUrl={logoUrl}
      previewText="You're invited to GoGoCash Admin"
      variant="admin"
      tag="Admin"
    >
      <BodyHeading>You've been invited to the admin console</BodyHeading>
      <BodyText>
        An administrator has invited you to GoGoCash Admin. Set your password to
        activate your account and sign in.
      </BodyText>
      <DetailRows rows={[{ label: 'Role', value: role }]} />
      <CtaButton href={url}>Accept invitation</CtaButton>
      <FineText>
        This link expires in 7 days. If you weren't expecting this invitation, you
        can safely ignore this email.
      </FineText>
    </BrandedLayout>
  );
}

/** Admin password-reset email — graphite admin variant, English. */
export function AdminPasswordResetEmail({ logoUrl, url }: ResetProps) {
  return (
    <BrandedLayout
      logoUrl={logoUrl}
      previewText="Reset your GoGoCash Admin password"
      variant="admin"
      tag="Security"
    >
      <BodyHeading>Reset your admin password</BodyHeading>
      <BodyText>
        We received a request to reset your GoGoCash Admin password. Use the button
        below to choose a new one.
      </BodyText>
      <CtaButton href={url}>Reset password</CtaButton>
      <FineText>
        This link expires in 1 hour. If you didn't request this, ignore this
        email — your password won't change.
      </FineText>
    </BrandedLayout>
  );
}
