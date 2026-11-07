import { Column, Link, Row, Section, Text } from '@react-email/components';
import { emailTheme, fontFor, type BrandVariant, type EmailLocale } from '../theme';

const c = emailTheme.color;

type Props = {
  variant: BrandVariant;
  locale: EmailLocale;
  /**
   * The footer's own language mark, set only when the document is declared in
   * another language (#5722 review round 1): a Vietnamese email borrows this
   * English footer, and a screen reader should read it with English rules.
   */
  lang?: EmailLocale;
};

type FooterCopy = {
  tagline: string;
  help: string;
  privacy: string;
  address: string;
};

const COPY: Record<'member' | 'admin', Record<EmailLocale, FooterCopy>> = {
  member: {
    en: {
      tagline: 'Earn cash on every spend.',
      help: 'Help center',
      privacy: 'Privacy',
      address: 'GoGoCash · Bangkok, Thailand',
    },
    th: {
      tagline: 'รับเงินคืนทุกการใช้จ่าย',
      help: 'ศูนย์ช่วยเหลือ',
      privacy: 'ความเป็นส่วนตัว',
      address: 'GoGoCash · กรุงเทพฯ ประเทศไทย',
    },
  },
  admin: {
    en: {
      tagline: 'Internal · GoGoCash operations',
      help: 'Help center',
      privacy: 'Privacy',
      address: 'GoGoCash · Bangkok, Thailand',
    },
    th: {
      tagline: 'ภายในองค์กร · ฝ่ายปฏิบัติการ GoGoCash',
      help: 'ศูนย์ช่วยเหลือ',
      privacy: 'ความเป็นส่วนตัว',
      address: 'GoGoCash · กรุงเทพฯ ประเทศไทย',
    },
  },
};

const HELP_URL = 'https://gogocash.co/help';
const PRIVACY_URL = 'https://gogocash.co/privacy';

/** Branded footer: wordmark, tagline, help/privacy links, address. */
export function EmailFooter({ variant, locale, lang }: Props) {
  const copy = COPY[variant][locale];
  const isAdmin = variant === 'admin';
  return (
    <Section lang={lang} style={{ padding: '20px 28px 24px', backgroundColor: '#FCFDFC' }}>
      <Row>
        <Column>
          <Text style={{ margin: 0, fontSize: '15px', fontWeight: 700, letterSpacing: '-0.02em' }}>
            <span style={{ color: c.green }}>GoGo</span>
            <span style={{ color: c.mint }}>Cash</span>
            {isAdmin ? (
              <span style={{ color: c.graphite, fontSize: '11px', fontWeight: 700 }}> ADMIN</span>
            ) : null}
          </Text>
        </Column>
      </Row>
      <Text style={{ margin: '10px 0 0', fontSize: '12px', color: c.muted, fontFamily: fontFor(locale) }}>
        {copy.tagline}
      </Text>
      <Text style={{ margin: '10px 0 0', fontSize: '12px', color: c.soft, fontFamily: fontFor(locale) }}>
        <Link href={HELP_URL} style={{ color: c.greenSoft, textDecoration: 'none' }}>
          {copy.help}
        </Link>
        <span style={{ color: '#C7CEC9', padding: '0 6px' }}>·</span>
        <Link href={PRIVACY_URL} style={{ color: c.greenSoft, textDecoration: 'none' }}>
          {copy.privacy}
        </Link>
        <span style={{ color: '#C7CEC9', padding: '0 6px' }}>·</span>
        {copy.address}
      </Text>
    </Section>
  );
}
