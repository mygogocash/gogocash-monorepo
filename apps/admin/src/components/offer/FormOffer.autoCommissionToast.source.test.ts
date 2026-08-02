import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const formSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "FormOffer.tsx"),
  "utf8",
);

/**
 * "Auto applying with N% fee" has three outcomes, and only ONE of them actually
 * reached the affiliate partner:
 *
 *   1. live fetch returned a rate      -> genuine partner fetch  (success)
 *   2. live fetch returned no rate     -> fell back to the stored on-file rate
 *   3. live fetch threw                -> fell back to the stored on-file rate
 *
 * Cases 2 and 3 used to call `toast.success("Using partner rate on file …")`,
 * which reads as "fetched from the partner". That is how a real cross-merchant
 * defect in the Involve lookup stayed invisible: admins saw a green toast plus a
 * plausible number and reasonably concluded the per-merchant fetch had worked.
 * A fallback must be visibly distinct from a successful partner fetch.
 *
 * Source-level assertions (not render-level) to match this component's existing
 * signal tests — FormOffer is ~4.8k lines and its Cashback controls sit inside a
 * `disabled` fieldset behind an Edit gate, so a click-level test needs a shared
 * edit-mode harness helper that does not exist yet.
 */
describe("FormOffer — auto commission fallback is not reported as a partner fetch", () => {
  it("reports the on-file fallback with a distinct non-success notice", () => {
    // react-hot-toast v2 has no `toast.warning`; the neutral `toast(msg, {icon})`
    // form is the library's supported way to signal "not an error, not a win".
    const fallbackToasts = formSource.match(
      /toast[.(][\s\S]{0,200}?rate on file/gi,
    );
    // Both fallback branches must still exist — applying the on-file rate is
    // the useful behaviour; only the "success" framing is wrong.
    expect(fallbackToasts).toHaveLength(2);
    for (const call of fallbackToasts ?? []) {
      expect(call).not.toMatch(/toast\.success/);
    }
  });

  it("still reports a genuine live partner fetch as a success", () => {
    expect(formSource).toMatch(
      /toast\.success\(\s*`Loaded partner rate \$\{data\.bestRatePercent\}%/,
    );
  });

  it("names the fallback as on-file rather than freshly fetched", () => {
    expect(formSource).toContain("Showing the rate on file");
  });
});
