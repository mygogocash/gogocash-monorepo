import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const formSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "FormOffer.tsx"),
  "utf8",
);

/**
 * The preview CALL SITE must feed the resolver both partner fields.
 *
 * The bug this guards: `resolveTrackingPeriodPreview` and the API resolver were
 * both updated so Confirm mirrors `payment_terms`, and both had passing tests —
 * but this call site still passed only `validation_terms`. Confirm therefore
 * showed the 30-day default while the partner block directly above it read 60,
 * on the same screen. Unit tests of the resolver cannot see that; only the call
 * site can.
 *
 * A source-level assertion is used because the surrounding component is a
 * 4000-line form whose preview is derived inside an IIFE during render — there
 * is no seam to call directly without standing up the whole editor.
 */
describe("FormOffer > tracking period preview call site", () => {
  const previewCall = (() => {
    const start = formSource.indexOf("resolveTrackingPeriodPreview(");
    expect(start).toBeGreaterThan(-1);
    // The argument object ends at the resolver's closing paren; a generous
    // window is fine because the assertions below are specific.
    return formSource.slice(start, start + 1200);
  })();

  it("passes validation_terms, which drives the Tracking window", () => {
    expect(previewCall).toContain("validation_terms:");
  });

  it("passes payment_terms, which drives the Confirm window", () => {
    expect(previewCall).toContain("payment_terms:");
  });

  /**
   * Both must come from the OFFER (partner feed), not from editable form state —
   * reading them off `form` would show the admin their own draft instead of what
   * the partner supplied.
   */
  it("sources both partner fields from the offer, not from form state", () => {
    expect(previewCall).toContain("offer?.validation_terms");
    expect(previewCall).toContain("offer?.payment_terms");
    expect(previewCall).not.toContain("form.validation_terms");
    expect(previewCall).not.toContain("form.payment_terms");
  });

  /** The auto label must not name only one of the two partner fields. */
  it("labels the auto source as covering both partner fields", () => {
    expect(formSource).toContain(
      "Auto — from partner validation and payment terms",
    );
    expect(formSource).not.toContain('"Auto — from partner validation terms"');
  });
});
