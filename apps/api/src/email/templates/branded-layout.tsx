import type { ReactNode } from 'react';
import {
  Body,
  Container,
  Head,
  Hr,
  Html,
  Preview,
  Section,
} from '@react-email/components';
import {
  accentFor,
  emailTheme,
  fontFor,
  type BrandVariant,
  type EmailLocale,
} from '../theme';
import { EmailHeader } from './email-header';
import { EmailFooter } from './email-footer';

const c = emailTheme.color;

type Props = {
  logoUrl: string;
  previewText: string;
  variant?: BrandVariant;
  locale?: EmailLocale;
  /** Short uppercase context tag shown in the header (e.g. "Verify"). */
  tag?: string;
  children: ReactNode;
};

/**
 * The single branded shell every transactional email is composed from:
 * masthead rule (identity green, or graphite for admin) + logo header, a
 * padded body slot, and the localized footer. Templates supply only the body.
 */
export function BrandedLayout({
  logoUrl,
  previewText,
  variant = 'member',
  locale = 'en',
  tag,
  children,
}: Props) {
  const accent = accentFor(variant);
  const fontFamily = fontFor(locale);
  return (
    <Html lang={locale} dir="ltr">
      <Head />
      <Preview>{previewText}</Preview>
      <Body
        style={{
          margin: 0,
          padding: '26px 18px',
          backgroundColor: c.bg,
          fontFamily,
          color: c.ink,
        }}
      >
        <Container
          style={{
            maxWidth: emailTheme.maxWidth,
            margin: '0 auto',
            backgroundColor: c.card,
            border: `1px solid ${c.line}`,
            borderTop: `4px solid ${accent}`,
            borderRadius: emailTheme.radius.lg,
            overflow: 'hidden',
          }}
        >
          <EmailHeader logoUrl={logoUrl} variant={variant} tag={tag} />
          <Section style={{ padding: '28px' }}>{children}</Section>
          <Hr style={{ margin: 0, border: 'none', borderTop: `1px solid ${c.line}` }} />
          <EmailFooter variant={variant} locale={locale} />
        </Container>
      </Body>
    </Html>
  );
}
