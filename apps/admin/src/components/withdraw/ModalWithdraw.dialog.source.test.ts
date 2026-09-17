/**
 * The withdraw review is a centred dialog, not a fullscreen takeover.
 *
 * It is a short review — payout, optional slip, status — and filling the screen
 * cost the operator the row they were working from, which is the context the
 * decision is made against.
 *
 * A source guard rather than a render test on purpose: what changed is layout
 * (fullscreen vs centred box, and who owns the scrolling), and neither
 * jsdom nor happy-dom lays out a flex column or resolves Tailwind, so a rendered
 * assertion here would measure nothing and pass whatever the markup said. The
 * real geometry was verified in the browser; this pins the decisions that
 * produced it so they cannot be undone silently.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(join(__dirname, "ModalWithdraw.tsx"), "utf8");

describe("withdraw review modal > presentation", () => {
  // Asserted against the WHOLE file, not a slice of the <Modal> tag. The first
  // attempt sliced up to the first ">" after "<Modal" — which is the arrow in
  // `onClose={() => setOpenModal(false)}`, several lines above the prop being
  // checked. The slice therefore never contained `isFullscreen` and the test
  // passed just as happily with it restored. `isFullscreen` appears nowhere else
  // in this file, so the whole-source check is both simpler and honest.
  it("opens as a centred dialog, never fullscreen", () => {
    expect(source).not.toContain("isFullscreen");
  });

  // Modal renders its dimmed, click-to-close backdrop ONLY on the
  // non-fullscreen branch. Losing that branch takes the backdrop with it, and a
  // popup you cannot dismiss by clicking away stops reading as a popup.
  it("keeps the branch that supplies the dismissable backdrop", () => {
    const modal = readFileSync(
      join(__dirname, "..", "ui", "modal", "index.tsx"),
      "utf8",
    );
    // Centred reviews use <dialog closedby="any"> plus a geometry fallback
    // for engines without closedBy (Safari). Content-area editors stay a
    // portal panel and still get the click-to-close dimmer.
    expect(modal).toContain('closedby="any"');
    expect(modal).toContain("shouldLightDismissDialog");
    expect(modal).toMatch(/\{!isFullscreen &&[^(]*\(/);
    expect(modal).toContain("onClick={onClose}");
  });

  // The body used to be its own scroller because the fullscreen shell never
  // scrolled. The centred branch caps height and scrolls itself, so keeping the
  // inner one produced a scrollbar inside a scrollbar.
  it("leaves scrolling to the dialog instead of nesting a second scroller", () => {
    expect(source).not.toContain("min-h-0 flex-1 space-y-6 overflow-y-auto");
  });

  it("drops the fullscreen-sized padding that a small dialog does not want", () => {
    expect(source).not.toContain("p-5 sm:p-6 md:p-8 lg:p-10");
  });

  // Actions sit in a footer AFTER the fields, right-aligned. Position is the
  // whole point here, so this checks ORDER in the file rather than mere
  // presence: both buttons still exist if they slide back up beside the title,
  // and every presence-only assertion would still pass.
  it("puts the actions below the fields, not beside the title", () => {
    // Match the LABEL on its own line. A plain indexOf("Close") hits `onClose`
    // in the Modal props near the top of the file, which sits before every
    // field and made this assertion fail while the layout was in fact correct.
    const labelIndex = (label: string) => {
      const m = source.match(new RegExp(`^\\s*${label}\\s*$`, "m"));
      return m?.index ?? -1;
    };
    const heading = source.indexOf("Check Request Withdraw");
    const statusField = source.indexOf("Select Status");
    const close = labelIndex("Close");
    const save = labelIndex("Save Changes");

    expect(heading).toBeGreaterThan(-1);
    expect(statusField).toBeGreaterThan(-1);
    expect(close).toBeGreaterThan(-1);
    expect(save).toBeGreaterThan(-1);
    // Both actions come after the last field, i.e. they are in the footer.
    expect(close).toBeGreaterThan(statusField);
    expect(save).toBeGreaterThan(statusField);
    // Cancel before confirm, so tabbing forward reaches Close first.
    expect(close).toBeLessThan(save);
  });

  it("right-aligns the footer", () => {
    const footer = source.slice(source.indexOf("Select Status"));
    expect(footer).toContain("justify-end");
  });
});
