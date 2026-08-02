import { Column, Img, Row, Section, Text } from '@react-email/components';
import { emailTheme, type BrandVariant } from '../theme';

const c = emailTheme.color;

type Props = {
  logoUrl: string;
  variant: BrandVariant;
  /** Short uppercase label shown on the right (e.g. "Verify", "Cashback", "Admin"). */
  tag?: string;
};

/** Branded email header: hosted logo on the left, optional context tag on the right. */
export function EmailHeader({ logoUrl, variant, tag }: Props) {
  const isAdmin = variant === 'admin';
  const tagColor = isAdmin ? c.graphite : c.green;
  const tagBg = isAdmin ? c.graphiteSoft : c.mintSoft;
  return (
    <Section style={{ padding: '20px 28px', borderBottom: `1px solid ${c.line}` }}>
      <Row>
        <Column>
          <Img
            src={logoUrl}
            alt="GoGoCash"
            height={26}
            style={{ display: 'block', height: '26px', width: 'auto' }}
          />
        </Column>
        {tag ? (
          <Column align="right">
            <Text
              style={{
                margin: 0,
                display: 'inline-block',
                fontSize: '10px',
                fontWeight: 700,
                letterSpacing: '0.12em',
                textTransform: 'uppercase',
                color: tagColor,
                backgroundColor: tagBg,
                padding: '5px 10px',
                borderRadius: emailTheme.radius.pill,
              }}
            >
              {tag}
            </Text>
          </Column>
        ) : null}
      </Row>
    </Section>
  );
}
