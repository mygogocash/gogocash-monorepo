import { Section, Text } from '@react-email/components';

import { emailTheme } from '../theme';
import { BrandedLayout } from './branded-layout';
import { BodyHeading, BodyText, DetailRows, FineText } from './ui';

const c = emailTheme.color;

type Props = {
  logoUrl: string;
  /** The redacted Markdown report the admin pressed Send on. */
  report: string;
  /** The page's route template. */
  route: string;
  errorCode: string | null;
  /** The failing answer's correlation id; null when it carried none. */
  requestId: string | null;
  /** A masked screenshot is attached to this email (#5710 E4). */
  hasScreenshot: boolean;
};

/**
 * #5710 E7: the "Problem report" email a Super Admin gets when an admin
 * presses Send to Super Admin. The graphite `admin` variant of the branded
 * shell, like every internal mail.
 *
 * The report is placed as text, so React escapes every character of it, a
 * `<script>` included. The page, the error code and the reference come from
 * facts the API checked by shape; the reporter is deliberately not named
 * here: Platform activity says who sent it, and the email stays as clean as
 * the copied report, so it can be pasted to an AI as it is.
 *
 * A masked screenshot (E4) is a file on the email, never part of its body: the
 * email says it is attached and draws nothing, so no mail client loads a
 * picture and no address in it can leak by being opened. The masking ran in the
 * admin's browser and the API cannot check it, so the email says to handle the
 * picture as personal data (review of #6098, IR-4).
 */
export function ProblemReportEmail({
  logoUrl,
  report,
  route,
  errorCode,
  requestId,
  hasScreenshot,
}: Props) {
  return (
    <BrandedLayout
      logoUrl={logoUrl}
      previewText="A problem report from the admin"
      variant="admin"
      locale="en"
      tag="Problem report"
    >
      <BodyHeading>Problem report</BodyHeading>
      <BodyText>
        An admin pressed Send to Super Admin in Report this problem. Personal
        data is removed from the report below. Use the reference to find the
        matching lines in the API log.
      </BodyText>
      {hasScreenshot ? (
        <BodyText>
          A masked screenshot is attached to this email as
          problem-report-screenshot.png. It is not shown here. The admin&apos;s
          browser covered the personal data the page marks, and the emails,
          phone numbers and ids it could recognise. Names a page does not mark
          can still show, and the API cannot check the picture: treat it as
          personal data, do not forward it, and delete it once the problem is
          fixed.
        </BodyText>
      ) : null}
      <DetailRows
        rows={[
          { label: 'Reference', value: requestId ?? 'None' },
          { label: 'Error code', value: errorCode ?? 'None' },
          { label: 'Page', value: route },
        ]}
      />
      <Section
        style={{
          backgroundColor: c.graphiteSoft,
          border: `1px solid ${c.line}`,
          borderRadius: emailTheme.radius.sm,
          padding: '14px 16px',
          margin: '4px 0 18px',
        }}
      >
        <Text
          style={{
            margin: 0,
            fontFamily:
              "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace",
            fontSize: '12.5px',
            lineHeight: '1.55',
            color: c.ink,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
          }}
        >
          {report}
        </Text>
      </Section>
      <FineText>
        Sent only because an admin pressed Send. Platform activity says who sent
        it. This is an automated internal message; do not reply.
      </FineText>
    </BrandedLayout>
  );
}
