import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { styleBlocks } from "../test-support/spendFigureStyles";

/*
 * A control may only look dim because it IS dim.
 *
 * `subscriptionButton` shipped with the disabled treatment baked into its base
 * style — `opacity: 0.58`, the value this file applies deliberately as
 * `passwordButtonDisabled`. All six of its call sites are `Link`/`openURL`
 * navigation controls with no disabled condition at all, so the dimming was
 * never conditional on anything: six controls simply rendered permanently
 * faded, and a member had no way to tell them from a control that was off.
 *
 * The specific regression is pinned below, but the general rule is what keeps
 * it from recurring on the next control: a style that dims must SAY it is the
 * disabled one. Deriving that from the style names rather than from a list
 * means a new control is covered the day it is written.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "..", "..");
const SCREEN = "src/screens/CustomerAccountSettingsScreen.tsx";
const source = fs.readFileSync(path.join(mobileRoot, SCREEN), "utf8");
const styles = styleBlocks(source);

function opacityOf(body: string): number | null {
  const match = /\bopacity:\s*([\d.]+)/.exec(body);
  return match ? Number(match[1]) : null;
}

describe("account settings control states", () => {
  it("does not dim the enabled subscription control", () => {
    const body = styles.get("subscriptionButton");
    expect(body).toBeDefined();
    expect(opacityOf(body as string)).toBeNull();
  });

  it("reduces opacity only in styles that name themselves disabled", () => {
    const dimmed = [...styles.entries()]
      .filter(([, body]) => {
        const value = opacityOf(body);
        return value !== null && value < 1;
      })
      .map(([name]) => name);

    // Sanity: if this ever empties, the scan has broken rather than the file
    // having become clean, and every assertion below would pass vacuously.
    expect(dimmed.length).toBeGreaterThan(0);
    expect(dimmed.filter((name) => !name.endsWith("Disabled"))).toEqual([]);
  });
});
