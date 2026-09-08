/**
 * Deliberately correct, and the counterpart the gate must stay silent on.
 *
 * Its job is to catch over-reach: a rule that fires here is banning something
 * the set prescribes. Note what is present on purpose — every one of the eight
 * roles, colours drawn from all five meanings, a `text-` word that sets neither
 * size nor colour, and a variant prefix on both a size and a colour.
 *
 * Not reachable from the app; `lint-fixtures/` is outside `src`.
 */
export function OnSetFixture() {
  return (
    <div className="text-center">
      <h1 className="text-hero text-gray-900 dark:text-white">Hero</h1>
      <p className="text-page-desc text-gray-600 dark:text-gray-400">
        Page description
      </p>

      <h2 className="text-head-lg text-gray-900">Main header</h2>
      <p className="text-head-lg-desc text-gray-600">Main description</p>

      <h3 className="text-head-md text-brand-500 hover:text-brand-700">
        Medium header
      </h3>
      <p className="text-head-md-desc text-gray-600">Medium description</p>

      <span className="text-head-sm text-red-600">Small header</span>
      <span className="text-head-sm-desc text-gray-300">Small description</span>

      <span className="text-head-sm-desc text-amber-700">Careful</span>
      <span className="text-head-sm-desc text-success-600">That worked</span>
      <span className="text-head-sm text-gray-600/70">Faded but on set</span>
      <span className="text-head-sm text-gray-900 text-shadow-sm">
        Shadow is neither a size nor a colour
      </span>
      <span className="text-head-lg/9 text-gray-900">
        A role carrying its own leading
      </span>
      <span className="!text-head-md text-gray-900">A role made important</span>
    </div>
  );
}
