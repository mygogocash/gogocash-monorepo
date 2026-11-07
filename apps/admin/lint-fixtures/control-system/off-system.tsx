/**
 * Deliberately wrong. Every control here departs from the system in exactly one
 * way, so `controlSystemContract.test.ts` can assert the gate names each rule.
 *
 * Not reachable from the app; `lint-fixtures/` is outside `src`.
 */
export function OffSystemFixture() {
  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-5 dark:bg-gray-800">
      <button
        type="button"
        className="bg-brand-500 hover:bg-brand-600 inline-flex h-10 items-center justify-center rounded-lg px-4 text-sm text-white"
      >
        Off-ladder height
      </button>

      <button
        type="button"
        className="inline-flex h-9 items-center justify-center rounded-lg bg-blue-600 px-4 text-sm text-white hover:bg-blue-700"
      >
        Blue duplicating brand
      </button>

      <button
        type="button"
        className="inline-flex h-9 items-center justify-center rounded-lg bg-red-600 px-4 text-sm text-white hover:bg-red-700"
      >
        Raw red instead of the error ramp
      </button>

      <button
        type="button"
        className="bg-brand-600 hover:bg-brand-700 inline-flex h-9 items-center justify-center rounded-lg px-4 text-sm text-white"
      >
        Hover step used as a resting fill
      </button>

      <div className="rounded-xl border border-gray-200 p-4 dark:border-gray-700">
        Card border that is neither the card nor the control weight
      </div>

      <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 dark:bg-gray-900/40">
        Partial-opacity grey surface
      </div>

      <input type="file" accept="image/*" />

      <button
        type="button"
        className="bg-brand-500 hover:bg-brand-600 inline-flex h-12 items-center justify-center rounded-lg px-4 text-sm text-white"
      >
        Off-ladder height after an upload box
      </button>
      {/* A slash-star in a string opens no comment, so the button above is read. */}
    </div>
  );
}
