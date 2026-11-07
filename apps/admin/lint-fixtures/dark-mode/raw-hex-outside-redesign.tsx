/**
 * Fixture for `scripts/check-dark-pairs.mjs`. Must stay clean.
 *
 * The raw-colour rule is for the redesign folder only (#5705): the classic
 * admin's raw colours are counted by the design-token ratchet instead. This
 * file is outside `/src/redesign/`, so the same planted tile is not a finding
 * here. Exercised by `src/lib/darkModeContract.test.ts`.
 */
export function ClassicTile() {
  return <div className="text-ggc-info bg-[#EAF0FB]">Awaiting details</div>;
}
