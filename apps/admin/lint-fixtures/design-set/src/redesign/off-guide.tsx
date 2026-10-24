/**
 * Deliberately wrong for the redesign folder. Every value below is fine
 * elsewhere in the admin, or at least known to the gate, but the redesign has
 * its own approved guide and the owner's set stays out of it.
 *
 * Not reachable from the app; `lint-fixtures/` is outside `src`.
 */
export function OffGuideFixture() {
  return (
    <div className="text-center">
      <p className="text-head-sm text-ggc-ink">An owner role, guide colour</p>
      <p className="text-ggc-body text-gray-600">Guide size, owner colour</p>
      <p className="text-ggc-body text-white">Guide size, owner white</p>
      <p className="text-ggc-ink text-sm">A Tailwind size</p>
      <p className="text-ggc-ink text-[13px]">Arbitrary size</p>
      <p className="text-ggc-body text-[#00805f]">
        The accent hex, written raw
      </p>
    </div>
  );
}
