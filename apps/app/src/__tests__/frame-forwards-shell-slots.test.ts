import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * `ProfileSubPageFrame` renders `AccountPageShell`, and for a long time it
 * forwarded only some of what the shell understands. Each omission was a
 * reason for a page to bypass the frame rather than use it:
 *
 *   `overlay` — the shell's viewport-covering slot. The cookie consent banner
 *   lives there, and it is mounted by exactly four screens. Two of them are the
 *   public legal pages; without this prop, collapsing them onto the frame would
 *   have dropped the banner from the privacy notice page itself.
 *
 *   `showProfileRail` — the desktop profile rail. Both legal pages render it
 *   today for a signed-in desktop reader, and `customer-terms-of-service-parity`
 *   asserts it by name.
 *
 * Both are OPT-IN and default to the shell's own default, so every existing
 * caller renders exactly as before.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "..", "..");
const frame = fs.readFileSync(
  path.join(mobileRoot, "src/components/ProfileSubPageFrame.tsx"),
  "utf8",
);

describe("the sub-page frame forwards the shell slots a page cannot reach otherwise", () => {
  it("accepts and passes the overlay slot", () => {
    expect(frame).toMatch(/overlay\?:\s*ReactNode/);
    expect(frame).toMatch(/overlay=\{overlay\}/);
  });

  it("accepts and passes the desktop profile rail", () => {
    expect(frame).toMatch(/showProfileRail\?:\s*boolean/);
    expect(frame).toMatch(/showProfileRail=\{showProfileRail\}/);
  });
});
