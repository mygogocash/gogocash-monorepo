/**
 * Fixture for `scripts/check-dark-pairs.mjs`. Must stay clean.
 *
 * Proves two things the scanner has to get right: correctly paired surfaces are
 * not reported (no false positives on the canonical card shell), and the
 * `dark-ok:` escape hatch actually suppresses a finding.
 *
 * Exercised by `src/lib/darkModeContract.test.ts`.
 */
export function PairedCard() {
  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-5 dark:border-gray-800 dark:bg-white/[0.03]">
      <h2 className="text-xl font-semibold text-gray-900 dark:text-white">
        Action center
      </h2>
      <span className="rounded-full bg-gray-100 px-3 py-1 text-gray-700 dark:bg-gray-800 dark:text-gray-300">
        3 active
      </span>
    </div>
  );
}

export function pairedSeverityClass(severity: "high" | "low"): string {
  return severity === "high"
    ? "border-error-200 bg-error-50 text-error-800 dark:border-error-800 dark:bg-error-950/30 dark:text-error-200"
    : "border-gray-200 bg-gray-50 text-gray-800 dark:border-gray-800 dark:bg-white/[0.04] dark:text-gray-200";
}

export function ToggleKnob({ on }: { on: boolean }) {
  return (
    <span className={on ? "bg-brand-500" : "bg-gray-200 dark:bg-white/10"}>
      {/* dark-ok: the knob is a white pip on a coloured track, so it stays
          white in both themes — a dark twin would make it vanish. */}
      <span
        className={`size-6 rounded-full bg-white ${
          on ? "translate-x-5" : "translate-x-0"
        }`}
      />
    </span>
  );
}

export function InteractionOnly() {
  // Resting state is themed; a light hover value is out of scope by design.
  return (
    <button className="text-gray-500 hover:bg-gray-100 dark:text-gray-400">
      Menu
    </button>
  );
}
