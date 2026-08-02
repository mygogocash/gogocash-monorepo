/**
 * Fixture for `scripts/check-dark-pairs.mjs`. Deliberately broken.
 *
 * Each shape below is lifted from the real regression it guards against: the
 * Action Center card and severity tiles, and the Executive Summary confidence
 * pill, all of which shipped without dark twins and rendered white on a dark
 * dashboard. Exercised by `src/lib/darkModeContract.test.ts`.
 *
 * Do not "fix" this file — the test asserts the scanner rejects it.
 */
export function UnpairedCard() {
  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-5">
      <h2 className="text-xl font-semibold text-gray-900">Action center</h2>
      <span className="rounded-full bg-gray-100 px-3 py-1 text-gray-700">
        3 active
      </span>
    </div>
  );
}

export function unpairedSeverityClass(severity: "high" | "low"): string {
  return severity === "high"
    ? "border-error-200 bg-error-50 text-error-800"
    : "border-gray-200 bg-gray-50 text-gray-800";
}

export function UnpairedPill({ high }: { high: boolean }) {
  return (
    <span
      className={`rounded-full px-2.5 py-1 ${
        high
          ? "bg-success-50 text-success-700"
          : "bg-warning-50 text-warning-700"
      }`}
    >
      Data confidence
    </span>
  );
}
