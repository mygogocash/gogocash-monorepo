import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const formSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "FormOffer.tsx"),
  "utf8",
);

/**
 * Extract the whole `saveTrackingPeriodEdit` body by brace matching.
 *
 * These assertions previously sliced a fixed 2200-character window. When the
 * handler grew per-window validation, the FormData appends fell OUTSIDE that
 * window and the guards failed while the code was correct — the same trap the
 * sibling CreateBrandForm source test documents. Brace matching cannot drift.
 */
function extractSaveHandler(source: string): string {
  const start = source.indexOf("const saveTrackingPeriodEdit");
  if (start === -1) {
    throw new Error("saveTrackingPeriodEdit not found in FormOffer.tsx");
  }
  let depth = 0;
  let seenBody = false;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === "{") {
      depth += 1;
      seenBody = true;
    } else if (ch === "}") {
      depth -= 1;
      if (seenBody && depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error("Unbalanced braces while extracting saveTrackingPeriodEdit");
}

describe("FormOffer — Cashback tracking period section", () => {
  it("renders an offer-section-tracking-period section with its own edit/save handlers", () => {
    expect(formSource).toContain('id="offer-section-tracking-period"');
    expect(formSource).toContain("beginEditTrackingPeriod");
    expect(formSource).toContain("cancelEditTrackingPeriod");
    expect(formSource).toContain("saveTrackingPeriodEdit");
  });

  it("saveTrackingPeriodEdit appends all three modes, and each day count only for its own pinned window", () => {
    const handler = extractSaveHandler(formSource);
    // Per-window modes travel, plus the legacy shared switch kept in step so a
    // reader that only knows the old field is not misled.
    // Wrap-tolerant: Prettier splits a long append across lines, so matching the
    // literal `fd.append("name"` would fail on formatting rather than on intent.
    for (const field of [
      "tracking_period_mode",
      "tracking_mode",
      "confirm_mode",
    ]) {
      expect(handler).toMatch(new RegExp(`fd\\.append\\(\\s*"${field}"`));
    }
    // Day counts are guarded behind the manual branch so auto saves leave the
    // stored manual values untouched server-side.
    expect(handler).toMatch(
      /if \(trackingManual\)[\s\S]*?fd\.append\("tracking_days"[\s\S]*?if \(confirmManual\)[\s\S]*?fd\.append\("confirm_days"/,
    );
  });

  it("the section nav has a Cashback tracking period jump link", () => {
    expect(formSource).toMatch(
      /id:\s*"offer-section-tracking-period",\s*label:\s*"Cashback tracking period"/,
    );
  });

  it("read mode previews the resolved steps via the shared preview resolver", () => {
    expect(formSource).toContain("resolveTrackingPeriodPreview");
    expect(formSource).toContain("formatTrackingDays");
  });

  it("saveTrackingPeriodEdit always appends flow_type and both subtitles (empty string = clear to default)", () => {
    const handler = extractSaveHandler(formSource);
    expect(handler).toContain('fd.append("flow_type", form.flow_type)');
    expect(handler).toContain(
      'fd.append("tracking_subtitle", form.tracking_subtitle ?? "")',
    );
    expect(handler).toContain(
      'fd.append("confirm_subtitle", form.confirm_subtitle ?? "")',
    );
  });

  it("edit mode offers a two-step flow Switch above the day inputs", () => {
    expect(formSource).toContain(
      'label="Combined 2-step flow (Tracking and confirm)"',
    );
    expect(formSource).toContain('form.flow_type === "two_step"');
  });

  it("edit mode uses the shared editor so two_step exposes only the combined controls", () => {
    expect(formSource).toContain("<TrackingPeriodManualEditor");
    // One Auto/Manual setting drives both windows (owner, 27 Sep 2026).
    expect(formSource).toContain(
      'trackingMode={windowsManual ? "manual" : "auto"}',
    );
    expect(formSource).toContain(
      'confirmMode={windowsManual ? "manual" : "auto"}',
    );
    expect(formSource).toContain("flowType={form.flow_type}");
    expect(formSource).toContain("confirmDays={form.confirm_days}");
  });

  it("read mode collapses to a combined Tracking and confirm cell when two_step", () => {
    expect(formSource).toContain("Tracking and confirm");
  });
});
