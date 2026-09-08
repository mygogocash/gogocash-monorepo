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

      {/* An `!` must not hide a class. Tailwind v4 writes the suffix and v3 the
          prefix; both compile, and both already ship in this admin. */}
      <p className="!text-2xl">Important, v3 prefix</p>
      <p className="text-3xl!">Important, v4 suffix</p>
      <p className="sm:!text-5xl">Important behind a variant</p>
      <p className="!text-purple-500">Important colour</p>

      {/* A modifier must not stop a class being judged for what it is. */}
      <p className="text-6xl/10">Off-set size, with its own leading</p>
      <p className="text-gray-500/[0.5]">Off-set colour, bracket opacity</p>

      {/* Brackets are by definition outside a fixed set. */}
      <p className="text-[#ff0000]">Arbitrary colour</p>
      <p className="text-[var(--anything)]">Arbitrary colour, variable</p>
      <p className="text-[color:var(--x)]">Arbitrary colour, tagged</p>
      <p className="text-[13pt]">Arbitrary size, another unit</p>
      <p className="text-[length:14px]">Arbitrary size, tagged</p>

      {/* design-ok: the print stylesheet needs one oversized line and has no
          role for it; this is a permanent exception, not unconverted work. */}
      <p className="text-9xl text-gray-900">Print-only headline</p>
    </div>
  );
}
