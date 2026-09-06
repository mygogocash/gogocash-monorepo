/**
 * Deliberately wrong. Each line below leaves the design set in exactly one way,
 * so `adminDesignSetGate.test.ts` can assert the gate names each rule.
 *
 * This sentence quotes a class name, "text-7xl text-gray-900", on purpose: prose
 * that mentions a class must never become a finding. Quoting it is the hazard —
 * an unquoted mention is never even a candidate.
 *
 * Not reachable from the app; `lint-fixtures/` is outside `src`.
 */
export function OffSetFixture() {
  return (
    <div className="text-center">
      <p className="text-sm text-gray-600">Off-set size, on-set colour</p>
      <p className="text-head-sm text-gray-500">On-set size, off-set colour</p>
      <p className="text-[13px] text-gray-600">Arbitrary size</p>
      <p className="text-head-sm text-error-600">
        A colour from the older palette
      </p>
      <p className="text-head-sm dark:text-gray-100">Off-set only in dark</p>

      {/* design-ok: the print stylesheet needs one oversized line and has no
          role for it; this is a permanent exception, not unconverted work. */}
      <p className="text-9xl text-gray-900">Print-only headline</p>
    </div>
  );
}
