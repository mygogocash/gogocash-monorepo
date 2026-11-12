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
  /** The chrome's language: footer copy and font. Only en and th exist. */
  locale?: EmailLocale;
  /**
   * The language the body is written in, declared on `<html lang>` (#5722).
   * Defaults to `locale`. A Vietnamese body borrows the English chrome, and
   * without this it was declared `en`, so screen readers read it with English
   * rules. When it differs from `locale`, the footer carries `lang={locale}`.
   */
  lang?: EmailLocale | 'vi';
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
  lang = locale,
  tag,
  children,
}: Props) {
  const accent = accentFor(variant);
  const fontFamily = fontFor(locale);
  return (
    <Html lang={lang} dir="ltr">
      <Head>
        {/*
          The shell is drawn in light only (#5725 4.1a), so it says so: a mail
          app that honours these two metas shows the mint, the greens and the
          grey card as drawn. No dark styles exist to offer. Which apps honour
          them is for the screenshot pass on the card to confirm.
        */}
        <meta name="color-scheme" content="light" />
        <meta name="supported-color-schemes" content="light" />
      </Head>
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
          {/* A borrowed chrome is marked with its own language (#5722). */}
          <EmailFooter
            variant={variant}
            locale={locale}
            lang={lang === locale ? undefined : locale}
          />
        </Container>
      </Body>
    </Html>
  );
}
