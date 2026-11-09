/**
 * Release-gate proof harness for #5161, `android-expo-modules-v2-runtime` in
 * apps/app/expo-sdk-alignment.json. It calls each function that proof names on
 * a minified release build and shows PASS or FAIL per call.
 *
 * It exists only on release/1.0.13, between the proof build and the commit
 * that reverts it. It is never merged to main and never ships in a store build.
 * expo-haptics is called directly, not through lib/haptics, because that
 * wrapper swallows native failures by design and would hide the one thing this
 * proof looks for.
 */
import * as Application from "expo-application";
import { getRandomBytes, randomUUID } from "expo-crypto";
import { useEffect, useState } from "react";
import { ScrollView, Text } from "react-native";

type Row = { name: string; ok: boolean; detail: string };

function describe(value: unknown): string {
  if (value instanceof Uint8Array) return `Uint8Array(${value.length})`;
  return String(value);
}

async function runSmoke(): Promise<Row[]> {
  const rows: Row[] = [];
  const check = async (
    name: string,
    run: () => unknown,
    ok: (value: unknown) => boolean,
  ) => {
    try {
      const value = await run();
      rows.push({ name, ok: ok(value), detail: describe(value) });
    } catch (error) {
      rows.push({
        name,
        ok: false,
        detail: `threw ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  };
  await check(
    "Crypto.randomUUID",
    () => randomUUID(),
    (v) => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v),
  );
  await check(
    "Crypto.getRandomBytes(16)",
    () => getRandomBytes(16),
    (v) => v instanceof Uint8Array && v.length === 16 && v.some((b) => b !== 0),
  );
  await check(
    "Haptics.impactAsync(Light)",
    async () => {
      const Haptics = await import("expo-haptics");
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      return "played";
    },
    (v) => v === "played",
  );
  await check(
    "Application.nativeApplicationVersion",
    () => Application.nativeApplicationVersion,
    (v) => v === "1.0.13",
  );
  await check(
    "Application.nativeBuildVersion",
    () => Application.nativeBuildVersion,
    (v) => typeof v === "string" && v.length > 0,
  );
  await check(
    "Application.applicationId",
    () => Application.applicationId,
    (v) => typeof v === "string" && v.startsWith("co.gogocash"),
  );
  return rows;
}

export default function NativeSmokeRoute() {
  const [rows, setRows] = useState<Row[] | null>(null);
  useEffect(() => {
    void runSmoke().then((result) => {
      setRows(result);
      for (const row of result) {
        console.log(
          `[native-smoke] ${row.ok ? "PASS" : "FAIL"} ${row.name} ${row.detail}`,
        );
      }
    });
  }, []);
  return (
    <ScrollView contentContainerStyle={{ padding: 24, paddingTop: 96 }}>
      <Text style={{ fontSize: 20, fontWeight: "700" }}>
        Native smoke 1.0.13 (#5161)
      </Text>
      {rows === null ? (
        <Text style={{ marginTop: 12 }}>Running...</Text>
      ) : (
        rows.map((row) => (
          <Text
            key={row.name}
            style={{ marginTop: 12, color: row.ok ? "#0a7d32" : "#b00020" }}
          >
            {row.ok ? "PASS" : "FAIL"} {row.name}: {row.detail}
          </Text>
        ))
      )}
      {rows !== null ? (
        <Text style={{ marginTop: 20, fontSize: 18, fontWeight: "700" }}>
          {rows.every((row) => row.ok) ? "ALL PASS" : "SOME FAILED"}
        </Text>
      ) : null}
    </ScrollView>
  );
}
