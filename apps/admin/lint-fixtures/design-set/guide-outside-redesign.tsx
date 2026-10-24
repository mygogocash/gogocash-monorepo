/**
 * Deliberately wrong outside the redesign folder. The guide's tokens are
 * allowed under `src/redesign/` only; anywhere else the owner's set still
 * rules, so a guide token here is a finding like any other off-set value.
 *
 * Not reachable from the app; `lint-fixtures/` is outside `src`.
 */
export function GuideOutsideRedesignFixture() {
  return (
    <div className="text-center">
      <p className="text-ggc-body text-gray-900">A guide size, outside</p>
      <p className="text-head-sm text-ggc-ink">A guide colour, outside</p>
    </div>
  );
}
