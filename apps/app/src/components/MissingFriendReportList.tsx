import { useCallback, useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";

import { ListFilterBar } from "@mobile/components/ListFilterBar";
import { StatusPill, type StatusPillTone } from "@mobile/components/StatusPill";
import { getMobileEnv } from "@mobile/config/env";
import { webReferralPage } from "@mobile/design/webDesignParity";
import { formatDayIn } from "@mobile/i18n/dateLocale";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import {
  fetchReferralReports,
  type ReferralReport,
} from "@mobile/pdpa/referralReports";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { Text } from "@mobile/theme/AppText";
import {
  dataListCardStyle,
  dataListRowCopyStyle,
  dataListRowMetaStyle,
  dataListRowStyle,
  dataListRowTitleStyle,
} from "@mobile/theme/dataListRow";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";
import { spacing } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

/**
 * Every friend the inviter reported, each with its outcome (owner decision
 * 2026-10-18, #3672).
 *
 * OUTSIDE THE CARD, on purpose. The framed card above is the submission and
 * nothing else; this is a record of what has already been sent.
 *
 * IT IS THE SAME LIST AS THE INVITATIONS TABLE, not a lookalike. Heading, search
 * bar, one card of hairline-separated rows, and the shared `StatusPill` in its
 * quiet tone — every one of those from the same source the Referral page reads
 * (owner call 2026-09-17). Built by eye the first time, it came out at 15pt
 * against the reference's 17, gave every row its own bordered card, and grew a
 * private status tag; sharing the values is what stops that recurring.
 *
 * EVERY REPORT REACHES IT. A report is no longer credited on the spot: it
 * waits as Under review while a person checks it, then reads Account found or
 * Not found. The server answers `pending`, `approved` or `not_found`; anything
 * else is read as still waiting, because a state this build does not know is
 * not a decision it can show.
 *
 * IT HIDES ITSELF WHEN THERE IS NOTHING. A member who has never sent a report
 * should not meet an empty table explaining that it is empty.
 */

/** The pill for one report: its words and the meaning of its colour. */
export function reportPill(status: string): {
  label: string;
  tone: StatusPillTone;
} {
  const copy = webReferralPage.claim;
  if (status === "approved") {
    return { label: copy.reportsFoundPill, tone: "success" };
  }
  // Nothing failed: we simply found no account, so no alarm colour.
  if (status === "not_found") {
    return { label: copy.reportsNotFoundPill, tone: "outline" };
  }
  // Blue, the tag's own "with the team" tone.
  return { label: copy.reportsUnderReviewPill, tone: "info" };
}

export type MissingFriendReportListProps = {
  /** Injectable for tests; production talks to our own backend. */
  fetchReports?: typeof fetchReferralReports;
  /** Bumped by the form above after a send, to pull the list again. */
  refreshToken?: number;
};

export function MissingFriendReportList({
  fetchReports = fetchReferralReports,
  refreshToken = 0,
}: MissingFriendReportListProps) {
  const styles = useThemedStyles(createReportListStyles);
  const tc = useCopy();
  const locale = useActiveLocale();
  const [reports, setReports] = useState<ReferralReport[]>([]);
  const [search, setSearch] = useState("");

  useEffect(() => {
    let alive = true;
    void Promise.resolve()
      .then(() => fetchReports(getMobileEnv().apiUrl))
      .then((rows) => {
        if (alive) setReports(rows);
      })
      .catch(() => {
        if (alive) setReports([]);
      });
    return () => {
      alive = false;
    };
  }, [fetchReports, refreshToken]);

  const onSearchChange = useCallback((next: string) => setSearch(next), []);

  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return reports;
    return reports.filter((row) => row.masked.toLowerCase().includes(needle));
  }, [reports, search]);

  if (reports.length === 0) return null;

  return (
    <View style={styles.section}>
      <Text style={styles.heading}>{tc(webReferralPage.claim.reportsTitle)}</Text>
      {/* Search only: a member has a handful of reports, and the pill on each
          row already says where it stands. */}
      <ListFilterBar
        filters={[]}
        onSearchChange={onSearchChange}
        searchValue={search}
      />
      <View style={styles.card}>
        {shown.map((row, index) => {
          const pill = reportPill(row.status);
          return (
            <View
              key={`${row.masked}-${row.at ?? ""}-${index}`}
              style={styles.row}
            >
              <View style={styles.rowCopy}>
                <Text numberOfLines={1} style={styles.rowTitle}>
                  {row.masked}
                </Text>
                <Text numberOfLines={1} style={styles.rowMeta}>
                  {formatDayIn(row.at, locale) ?? ""}
                </Text>
              </View>
              {/* The SHARED pill the invitations row uses. */}
              <StatusPill label={tc(pill.label)} tone={pill.tone} />
            </View>
          );
        })}
        {shown.length === 0 ? (
          <View style={styles.row}>
            <Text style={styles.rowMeta}>
              {tc(webReferralPage.claim.reportsNoMatch)}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

function createReportListStyles(colors: ThemeColors) {
  return StyleSheet.create({
    /** The rhythm the invitations panel uses, so the two read as siblings. */
    section: { gap: spacing.md },
    heading: sectionHeaderStyle(colors),
    card: dataListCardStyle(colors),
    row: dataListRowStyle(colors),
    rowCopy: dataListRowCopyStyle(),
    rowTitle: dataListRowTitleStyle(colors),
    rowMeta: dataListRowMetaStyle(colors),
  });
}
