import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { DEFAULT_OFFER_DISPLAY_TAGS } from "@gogocash/contracts";

// Tripwire: every admin `offer_display_tags` toggle must have a real customer
// consumer. Two toggles shipped with NO customer effect — grab_coupon_tag was
// proxied off extra_store (wrong pill), and expire_in_days was never rendered.
// Both were type-invisible: the app's OfferDisplayTags Pick omitted them, so a
// dev couldn't read the right field. This test fails when a contract tag field
// has no property-access (`.field`) consumer anywhere in apps/app/src — forcing
// a wiring decision when a new tag is added.

const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function collectSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(full, acc);
    } else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !/\.(test|spec)\.tsx?$/.test(entry.name)
    ) {
      acc.push(full);
    }
  }
  return acc;
}

// Concatenated app source (production files only) — one scan for all fields.
const appSource = collectSourceFiles(srcRoot)
  .map((file) => readFileSync(file, "utf8"))
  .join("\n");

describe("offer_display_tags consumer guard", () => {
  const fields = Object.keys(DEFAULT_OFFER_DISPLAY_TAGS);

  it("every contract tag field is read by a customer consumer (`.field`)", () => {
    // Property access (`.grab_coupon_tag`), not the quoted names in the type
    // Pick — so a field that is only typed but never consumed still fails.
    const unconsumed = fields.filter(
      (field) => !appSource.includes(`.${field}`),
    );
    expect(unconsumed).toEqual([]);
  });
});
