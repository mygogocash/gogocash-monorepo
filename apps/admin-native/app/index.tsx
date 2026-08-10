/**
 * The app's directory, generated from SCREEN_REGISTRY.
 *
 * This was a hand-written list of 7 links while 46 routes were ported. It was
 * written when six screens existed and never grew, so 39 screens were reachable
 * only by typing a URL — the third enabling condition this migration got wrong
 * behind a healthy-looking route count, after the missing eas.json and the 18
 * missing route files.
 *
 * Deriving it means the list cannot drift again: porting a screen adds it here,
 * and un-porting one removes it, with no second place to remember.
 */
import { Link } from "expo-router";
import { FlatList, StyleSheet, Text, View } from "react-native";

import { approvedRoutes } from "@admin/migration/parallelRunApprovals";
import {
  type RiskBand,
  SCREEN_REGISTRY,
  resolveScreenTarget,
} from "@admin/migration/screenRegistry";

const BAND_ORDER: readonly RiskBand[] = ["read-only", "catalog", "money-path"];

const BAND_LABEL: Record<RiskBand, string> = {
  "read-only": "Read only",
  catalog: "Catalogue",
  "money-path": "Money path",
};

type Row =
  | { kind: "band"; band: RiskBand; count: number }
  | { kind: "route"; route: string; target: "native" | "web" };

/**
 * Every registry route has a router entrypoint. The same runtime decision as
 * the root migration gate labels which links lead to a deliberate web
 * fallback, including parity-blocked routes and unapproved money paths.
 */
function directory(): Row[] {
  const approvals = approvedRoutes();
  return BAND_ORDER.flatMap((band) => {
    const routes = SCREEN_REGISTRY.filter((entry) => entry.band === band).map(
      (entry) => ({
        route: entry.route,
        target: resolveScreenTarget(entry.route, {
          parallelRunApproved: approvals,
        }).target,
      }),
    );
    if (routes.length === 0) return [];
    return [
      { kind: "band" as const, band, count: routes.length },
      ...routes.map(({ route, target }) => ({
        kind: "route" as const,
        route,
        target,
      })),
    ];
  });
}

export default function IndexScreen() {
  return (
    <View style={styles.container} testID="directory-screen">
      <Text style={styles.title}>GoGoCash Admin</Text>
      <Text style={styles.body}>
        Dark build. Native sign-in requires the API session switch and a live
        session generation. Money-path screens open the web admin until a
        parallel-run approval names them.
      </Text>
      <Link href="/sign-in" style={styles.link}>
        Sign in
      </Link>

      <FlatList
        data={directory()}
        keyExtractor={(item) =>
          item.kind === "band" ? `band:${item.band}` : item.route
        }
        renderItem={({ item }) =>
          item.kind === "band" ? (
            <Text style={styles.band}>
              {BAND_LABEL[item.band]} · {item.count}
            </Text>
          ) : (
            // Dynamic segments cannot be linked without an id, so they are
            // listed as text rather than a link that would 404.
            <Text style={styles.link}>
              {item.route.includes("[") ? (
                <Text style={styles.dynamic}>
                  {item.route} (needs an id)
                  {item.target === "web"
                    ? " · web fallback (opens web admin)"
                    : ""}
                </Text>
              ) : (
                <Link href={item.route as never}>
                  {item.route}
                  {item.target === "web"
                    ? " · web fallback (opens web admin)"
                    : ""}
                </Link>
              )}
            </Text>
          )
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, gap: 8, padding: 24 },
  title: { fontSize: 24, fontWeight: "600" },
  body: { fontSize: 13, lineHeight: 19 },
  band: { fontSize: 12, fontWeight: "700", paddingTop: 14 },
  link: { fontSize: 15, paddingVertical: 6 },
  dynamic: { fontSize: 15 },
});
