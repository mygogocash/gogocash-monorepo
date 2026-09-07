import { BrandedLayout } from './branded-layout';
import {
  BodyHeading,
  BodyText,
  BulletList,
  CtaButton,
  DetailRows,
  DetailTable,
  FineText,
} from './ui';

type Props = {
  logoUrl: string;
  subject: string;
  lines: readonly string[];
  /** Short uppercase context tag for the header, e.g. "Withdrawals". */
  tag: string;
  /** Labelled facts. Omitted by alerts that have not been restructured. */
  rows?: readonly { label: string; value: string; group?: number }[];
  /** Column names for a digest table. Present only with `table`. */
  tableHeader?: readonly string[];
  /** One string per cell, per record. The renderer numbers the rows. */
  table?: readonly (readonly string[])[];
  /** Closing provenance rows, rendered after the bullet list. */
  footerRows?: readonly { label: string; value: string; group?: number }[];
  /** Prose after the detail rows: what to do, once the facts are in. */
  closingLines?: readonly string[];
  /** Batch names, one per line. */
  items?: readonly string[];
  /** The single action for the reader. Omitted when there is nowhere to send them. */
  cta?: { label: string; href: string };
};

/**
 * Internal operations alert. Same branded shell as every other transactional
 * email, on the graphite `admin` variant so internal mail reads distinctly from
 * member mail (and the footer already says "Internal · GoGoCash operations").
 *
 * Deliberately NOT `NotificationEmail`: that template hardcodes an opt-out line
 * telling the reader they can turn these off in Account settings. Sent to an ops
 * distribution mailbox that instruction is both wrong and unactionable — the
 * recipient has no GoGoCash account settings and no way to opt out of an
 * operational alert. That single hardcoded string is why this file exists.
 *
 * Body lines come from `ops-alert-event.catalog.ts`; React escapes each on
 * render, so this is the escaping boundary for interpolated values.
 */
export function OpsAlertEmail({
  logoUrl,
  subject,
  lines,
  tag,
  rows,
  items,
  tableHeader,
  table,
  footerRows,
  closingLines,
  cta,
}: Props) {
  return (
    <BrandedLayout
      logoUrl={logoUrl}
      previewText={subject}
      variant="admin"
      locale="en"
      tag={tag}
    >
      <BodyHeading>{subject}</BodyHeading>
      {lines.map((line, i) => (
        <BodyText key={`line-${i}`}>{line}</BodyText>
      ))}
      {rows && rows.length > 0 ? <DetailRows rows={[...rows]} /> : null}
      {tableHeader && table && table.length > 0 ? (
        <DetailTable header={tableHeader} rows={table} />
      ) : null}
      {items && items.length > 0 ? <BulletList items={items} /> : null}
      {footerRows && footerRows.length > 0 ? (
        <DetailRows rows={[...footerRows]} />
      ) : null}
      {closingLines?.map((line, i) => (
        <BodyText key={`closing-${i}`}>{line}</BodyText>
      ))}
      {cta ? <CtaButton href={cta.href}>{cta.label}</CtaButton> : null}
      <FineText>
        This is an automated internal GoGoCash operations alert. Do not reply.
      </FineText>
    </BrandedLayout>
  );
}
