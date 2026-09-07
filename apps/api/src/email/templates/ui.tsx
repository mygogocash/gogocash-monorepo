import { Fragment, type ReactNode } from 'react';
import { Button, Column, Row, Section, Text } from '@react-email/components';
import { emailTheme } from '../theme';

const c = emailTheme.color;

/** Primary heading inside an email body. */
export function BodyHeading({ children }: { children: ReactNode }) {
  return (
    <Text
      style={{
        margin: '0 0 12px',
        fontSize: '22px',
        fontWeight: 800,
        lineHeight: 1.25,
        letterSpacing: '-0.015em',
        color: '#22302B',
      }}
    >
      {children}
    </Text>
  );
}

/** Standard body paragraph. */
export function BodyText({ children }: { children: ReactNode }) {
  return (
    <Text style={{ margin: '0 0 14px', fontSize: '15px', lineHeight: 1.62, color: c.ink }}>
      {children}
    </Text>
  );
}

/** Muted fine print (reassurance / ignore-if-unexpected lines). */
export function FineText({ children }: { children: ReactNode }) {
  return (
    <Text style={{ margin: '18px 0 0', fontSize: '13px', lineHeight: 1.6, color: c.muted }}>
      {children}
    </Text>
  );
}

/** The mint pill CTA button. */
export function CtaButton({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Section style={{ margin: '4px 0 8px' }}>
      <Button
        href={href}
        style={{
          backgroundColor: c.mint,
          color: c.white,
          fontSize: '15px',
          fontWeight: 700,
          textDecoration: 'none',
          padding: '14px 30px',
          borderRadius: emailTheme.radius.pill,
        }}
      >
        {children}
      </Button>
    </Section>
  );
}

/** The soft-mint highlighted code block used by OTP emails. */
export function CodeBox({ code }: { code: string }) {
  return (
    <Section
      style={{
        backgroundColor: c.mintSoft,
        border: `1px solid ${c.mintBorder}`,
        borderRadius: emailTheme.radius.md,
        padding: '22px',
        margin: '4px 0 18px',
        textAlign: 'center',
      }}
    >
      <Text
        style={{
          margin: 0,
          fontSize: '34px',
          fontWeight: 800,
          letterSpacing: '0.24em',
          color: c.green,
        }}
      >
        {code}
      </Text>
    </Section>
  );
}

/** A bordered label/value list for transaction details. */
/**
 * Names in a batch alert, one per line. Kept tighter than stacked `BodyText`
 * so a five-offer list reads as a list rather than five paragraphs.
 */
export function BulletList({ items }: { items: readonly string[] }) {
  return (
    <Section style={{ margin: '0 0 16px' }}>
      {items.map((item, i) => (
        <Text
          key={`item-${i}`}
          style={{
            fontSize: '15px',
            lineHeight: '1.5',
            margin: '0 0 4px',
            color: c.ink,
          }}
        >
          {`\u2022 ${item}`}
        </Text>
      ))}
    </Section>
  );
}

/**
 * A digest table: one row per record, each column named once in a header.
 *
 * `DetailRows` is the wrong shape for a list — it repeats every label on every
 * record. The leading number column belongs to the component rather than the
 * caller, so numbering cannot drift from row order.
 *
 * Column widths are left to the client: an email table that pins them breaks
 * the moment a conversion id is longer than the sample it was designed against.
 */
export function DetailTable({
  header,
  rows,
}: {
  header: readonly string[];
  rows: readonly (readonly string[])[];
}) {
  return (
    <Section style={{ margin: '4px 0 20px', overflowX: 'auto' }}>
      <table
        cellPadding={0}
        cellSpacing={0}
        style={{
          width: '100%',
          borderCollapse: 'collapse',
          border: `1px solid ${c.line}`,
          fontSize: '13px',
        }}
      >
        <thead>
          <tr>
            {['#', ...header].map((label, i) => (
              <th
                key={`h-${i}`}
                align="left"
                style={{ padding: '9px 10px', borderBottom: `1px solid ${c.line}`, color: c.muted, fontWeight: 600, whiteSpace: 'nowrap' }}
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, r) => (
            <tr key={`r-${r}`}>
              {[String(r + 1), ...row].map((cell, i) => (
                <td
                  key={`c-${r}-${i}`}
                  align="left"
                  style={{ padding: '9px 10px', borderTop: r === 0 ? undefined : `1px solid ${c.line}`, color: i === 0 ? c.muted : c.ink }}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  );
}

export function DetailRows({
  rows,
}: {
  rows: Array<{ label: string; value: string; group?: number }>;
}) {
  return (
    <Section
      style={{
        border: `1px solid ${c.line}`,
        borderRadius: emailTheme.radius.sm,
        margin: '4px 0 20px',
        padding: '4px 15px',
      }}
    >
      {rows.map((r, i) => {
        // A change of `group` is the reader's blank line: an empty spacer row
        // in place of the hairline, so the box reads as blocks rather than one
        // flat list. A real table row, not a margin — Outlook drops margins
        // between table rows, and the grouping is the point of the layout.
        const breaks = i > 0 && r.group !== rows[i - 1].group;
        return (
          <Fragment key={`${r.label}-${i}`}>
            {breaks ? (
              <Row data-ops-row-break="true">
                <Column style={{ height: '10px', fontSize: '1px', lineHeight: '10px' }}>&nbsp;</Column>
              </Row>
            ) : null}
            <Row
              style={i > 0 && !breaks ? { borderTop: `1px solid ${c.line}` } : undefined}
            >
              <Column style={{ padding: '11px 0', fontSize: '13.5px', color: c.muted }}>{r.label}</Column>
              <Column
                align="right"
                style={{ padding: '11px 0', fontSize: '13.5px', fontWeight: 600, color: c.ink }}
              >
                {r.value}
              </Column>
            </Row>
          </Fragment>
        );
      })}
    </Section>
  );
}
