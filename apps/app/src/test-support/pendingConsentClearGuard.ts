import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Tripwire for the pending age/privacy consent leak (#5166 / #6093).
 *
 * The two flags only exist to cross an OAuth redirect (#1009). An attempt that
 * ends without a session must drop them (`clearPendingConsent`), or the next
 * person who opens sign-in in the same tab or app session sees both boxes
 * already ticked. A started redirect must keep them.
 *
 * Lesson: docs/agents/lessons/app/2026-11-11-clear-at-the-end-of-an-attempt-but-hold-what-a-retry-needs.md
 */

const appRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));

const SKIPPED_DIRS = new Set([
  "node_modules",
  "__tests__",
  "test-support",
  "dist",
]);

/** Own module defines the helpers; it is not an attempt site. */
const OWN_MODULE = "src/auth/pendingAgeAttestation.ts";

const SET_CALL =
  /\bsetPending(?:AgeAttestation|PrivacyAcceptance)\s*\(/;
const PEEK_CALL =
  /\bpeekPending(?:AgeAttestation|PrivacyAcceptance)\s*\(/;
const CLEAR_CALL = /\bclearPendingConsent\s*\(/;

export type PendingConsentClearRisk =
  | { kind: "set-without-clear"; file: string }
  | { kind: "callback-peek-without-finally-clear"; file: string }
  | { kind: "early-return-after-set"; file: string; line: number };

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) {
        out.push(...listSourceFiles(join(dir, entry.name)));
      }
      continue;
    }
    if (/\.(?:[cm]?[jt]sx?)$/.test(entry.name)) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

function posixRelative(filePath: string): string {
  return relative(appRoot, filePath).split("\\").join("/");
}

function hasFinallyClear(source: string): boolean {
  // `clearPendingConsent()` must sit inside a `finally { … }` so a mid-exchange
  // unmount still drops the flags (the #6093 lesson).
  return /finally\s*\{[\s\S]*?\bclearPendingConsent\s*\(/.test(source);
}

/**
 * After a `setPending*`, a bare `return` that skips `clearPendingConsent` before
 * the attempt's `catch`/`finally` is the #5166 class — unless the return is the
 * intentional redirect keep (`auth/redirect-pending` / LINE redirect-started).
 *
 * Windowed scan (not a full parser): the live offender sits tens of lines after
 * the set, still inside the same `try`.
 */
export function findEarlyReturnsAfterSet(
  source: string,
  filePath = "snippet.tsx",
): PendingConsentClearRisk[] {
  const risks: PendingConsentClearRisk[] = [];
  const lines = source.split("\n");
  const WINDOW = 100;
  const seen = new Set<number>();

  for (let i = 0; i < lines.length; i += 1) {
    // One scan per age set is enough; privacy is always parked beside it.
    if (!/\bsetPendingAgeAttestation\s*\(/.test(lines[i] ?? "")) {
      continue;
    }

    const end = Math.min(lines.length, i + 1 + WINDOW);
    for (let j = i + 1; j < end; j += 1) {
      const line = lines[j] ?? "";
      const trimmed = line.trim();

      // Stop at the attempt's clear — later returns are past the end of the set.
      // Do not stop on nested `catch` (native Apple/Google have their own).
      if (CLEAR_CALL.test(line)) {
        break;
      }
      if (!/^return\b/.test(trimmed) || isRedirectKeepReturn(lines, j)) {
        continue;
      }

      const clearedJustBefore = lines
        .slice(Math.max(i + 1, j - 4), j)
        .some((candidate) => CLEAR_CALL.test(candidate));
      if (clearedJustBefore || seen.has(j + 1)) {
        continue;
      }

      seen.add(j + 1);
      risks.push({
        kind: "early-return-after-set",
        file: filePath,
        line: j + 1,
      });
    }
  }

  return risks;
}

/** `auth/redirect-pending` and LINE's redirect-started throw must keep the flags. */
function isRedirectKeepReturn(lines: readonly string[], returnIndex: number): boolean {
  const windowStart = Math.max(0, returnIndex - 8);
  const window = lines.slice(windowStart, returnIndex + 1).join("\n");
  return (
    /auth\/redirect-pending/.test(window) ||
    /LineLoginRedirectStartedError/.test(window) ||
    /redirectStarted/.test(window)
  );
}

/** Risks for one source string (live file or reconstructed mutant). */
export function findPendingConsentClearRisks(
  source: string,
  filePath: string,
): PendingConsentClearRisk[] {
  const risks: PendingConsentClearRisk[] = [];
  const sets = SET_CALL.test(source);
  const peeks = PEEK_CALL.test(source);
  const clears = CLEAR_CALL.test(source);
  const isCallback = /Callback/i.test(filePath);

  if (sets && !clears) {
    risks.push({ kind: "set-without-clear", file: filePath });
  }

  if (isCallback && peeks && !hasFinallyClear(source)) {
    risks.push({ kind: "callback-peek-without-finally-clear", file: filePath });
  }

  risks.push(...findEarlyReturnsAfterSet(source, filePath));
  return risks;
}

/** Every production `.ts`/`.tsx` under `apps/app` that is not the helper module. */
export function listPendingConsentGuardTargets(): string[] {
  return ["src", "app"]
    .flatMap((dir) => listSourceFiles(join(appRoot, dir)))
    .map(posixRelative)
    .filter((rel) => rel !== OWN_MODULE);
}

/** Sweep the live app source for the #5166 / #6093 class. */
export function sweepPendingConsentClearRisks(): PendingConsentClearRisk[] {
  return listPendingConsentGuardTargets().flatMap((rel) => {
    const source = readFileSync(join(appRoot, rel), "utf8");
    if (!SET_CALL.test(source) && !PEEK_CALL.test(source)) {
      return [];
    }
    return findPendingConsentClearRisks(source, rel);
  });
}
