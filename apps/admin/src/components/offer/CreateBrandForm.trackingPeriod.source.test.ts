import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const formSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "CreateBrandForm.tsx"),
  "utf8",
);

/**
 * Extract the whole `handleSubmit` function by brace matching.
 *
 * These assertions previously sliced a fixed 5500-character window after
 * `const handleSubmit`. As the handler grew (the #519 country guard, the
 * required-affiliate-URL check) the FormData appends fell OUTSIDE that window,
 * so the tests failed while the code was correct — a silent truncation that left
 * admin CI red. Deriving the real body removes the magic number: if the function
 * can't be located this throws loudly instead of quietly checking nothing.
 */
function extractHandleSubmit(source: string): string {
  const start = source.indexOf("const handleSubmit");
  if (start < 0) {
    throw new Error("handleSubmit not found in CreateBrandForm.tsx");
  }
  const open = source.indexOf("{", start);
  if (open < 0) {
    throw new Error("handleSubmit body opening brace not found");
  }

  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "{") {
      depth += 1;
    } else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        return source.slice(start, i + 1);
      }
    }
  }

  throw new Error("handleSubmit body has unbalanced braces");
}

describe("CreateBrandForm — Cashback tracking period section", () => {
  it("renders a create-brand-section-tracking-period section", () => {
    expect(formSource).toContain('id="create-brand-section-tracking-period"');
  });

  it("the section nav has a Cashback tracking period jump link after Policy", () => {
    expect(formSource).toMatch(
      /id:\s*"create-brand-section-tracking-period",\s*label:\s*"Cashback tracking period"/,
    );
    const policyIdx = formSource.indexOf('id: "create-brand-section-policy"');
    const trackingIdx = formSource.indexOf(
      'id: "create-brand-section-tracking-period"',
    );
    const mediaIdx = formSource.indexOf('id: "create-brand-section-media"');
    expect(policyIdx).toBeGreaterThanOrEqual(0);
    expect(trackingIdx).toBeGreaterThan(policyIdx);
    expect(mediaIdx).toBeGreaterThan(trackingIdx);
  });

  it("submit FormData appends tracking_period_mode always and day counts only in manual mode", () => {
    const handler = extractHandleSubmit(formSource);
    expect(handler).toContain('formData.append("tracking_period_mode"');
    expect(handler).toMatch(
      /=== "manual"[\s\S]*?formData\.append\("tracking_days"[\s\S]*?formData\.append\("confirm_days"/,
    );
  });

  it("submit FormData always appends flow_type and both subtitles", () => {
    const handler = extractHandleSubmit(formSource);
    expect(handler).toContain('formData.append("flow_type"');
    expect(handler).toContain(
      'formData.append("tracking_subtitle", trackingSubtitle ?? "")',
    );
    expect(handler).toContain(
      'formData.append("confirm_subtitle", confirmSubtitle ?? "")',
    );
  });

  it("offers a two-step flow Switch above the day inputs", () => {
    expect(formSource).toContain(
      'label="Combined 2-step flow (Tracking and confirm)"',
    );
    expect(formSource).toContain('flowType === "two_step"');
  });

  it("uses the shared editor so combined mode renders one day input and one subtitle", () => {
    expect(formSource).toContain("<TrackingPeriodManualEditor");
    // Create keeps the one shared switch, applied to both windows.
    expect(formSource).toContain("trackingMode={trackingPeriodMode}");
    expect(formSource).toContain("confirmMode={trackingPeriodMode}");
    expect(formSource).toContain("flowType={flowType}");
    expect(formSource).toContain("confirmDays={confirmDays}");
  });

  it("previews the resolved steps via the shared preview resolver", () => {
    expect(formSource).toContain("resolveTrackingPeriodPreview");
    expect(formSource).toContain("formatTrackingDays");
  });
});
