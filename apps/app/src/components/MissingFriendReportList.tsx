import { useCallback, useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";

import { ListFilterBar } from "@mobile/components/ListFilterBar";
import { StatusPill } from "@mobile/components/StatusPill";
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
 * What the inviter reported and we could not find (owner call 2026-09-17).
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
 * ONLY MISSES REACH IT. A friend who was found was credited on the spot and
 * moved to the invitations list, so nothing successful lingers here. That makes
 * this, in practice, a list of details worth re-checking.
 *
 * IT HIDES ITSELF WHEN THERE IS NOTHING. A member who has never had a report
 * fail should not meet an empty table explaining that it is empty.
 */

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
      {/* Search only — the rows are all one status, so a filter would offer a
          choice between "all" and "all". */}
      <ListFilterBar
        filters={[]}
        onSearchChange={onSearchChange}
        searchValue={search}
      />
      <View style={styles.card}>
        {shown.map((row) => (
          <View key={`${row.masked}-${row.at ?? ""}`} style={styles.row}>
            <View style={styles.rowCopy}>
              <Text numberOfLines={1} style={styles.rowTitle}>
                {row.masked}
              </Text>
              <Text numberOfLines={1} style={styles.rowMeta}>
                {formatDayIn(row.at, locale) ?? ""}
              </Text>
            </View>
            {/* The SHARED pill, in the same quiet tone the invitations row uses:
                nothing failed, we simply found no account, so no alarm colour. */}
            <StatusPill
              label={tc(webReferralPage.claim.reportsNotFoundPill)}
              tone="outline"
            />
          </View>
        ))}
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
