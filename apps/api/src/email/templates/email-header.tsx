import { Column, Img, Row, Section, Text } from '@react-email/components';
import { LOGO_RENDER_HEIGHT_PX, LOGO_RENDER_WIDTH_PX } from '../logo-asset';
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
          {logoUrl ? (
            // Explicit width as well as height: Word-rendered Outlook ignores
            // `width: auto` and will size the image (or its broken-image box)
            // unpredictably without one.
            <Img
              src={logoUrl}
              alt="GoGoCash"
              height={LOGO_RENDER_HEIGHT_PX}
              width={LOGO_RENDER_WIDTH_PX}
              style={{
                display: 'block',
                height: `${LOGO_RENDER_HEIGHT_PX}px`,
                width: `${LOGO_RENDER_WIDTH_PX}px`,
              }}
            />
          ) : (
            // No hosted asset configured: render the wordmark as text rather than
            // an <img> with an empty src, which mail clients draw as a broken
            // image (GH #1157).
            <Text
              style={{
                margin: 0,
                fontSize: '18px',
                fontWeight: 700,
                letterSpacing: '-0.02em',
              }}
            >
              <span style={{ color: c.green }}>GoGo</span>
              <span style={{ color: c.mint }}>Cash</span>
            </Text>
          )}
        </Column>
        {tag ? (
          <Column align="right">
            <Text
              style={{
                margin: 0,
                display: 'inline-block',
                // 11px is the floor for the tag (#5725 4.1a); it was 10px.
                fontSize: '11px',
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
