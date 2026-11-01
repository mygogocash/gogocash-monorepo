/**
 * #4350 kit tokens: control height 36 and the chat-list ground.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const tokensPath = resolve(
  __dirname,
  "../../../../../docs/design/admin-redesign/canvas/project/ds/ggcadmin/tokens.json",
);
const globalsPath = resolve(__dirname, "../../app/globals.css");

type SizeToken = { name: string; value: string };
type ColorToken = { name: string; value: { light: string } };

describe("kit tokens (D1 / #4350)", () => {
  it("control-height and control-height-sm are 36px; panel-width is 440px", () => {
    const tokens = JSON.parse(readFileSync(tokensPath, "utf8")) as {
      size: { tokens: SizeToken[] };
      color: { tokens: ColorToken[] };
    };
    const byName = Object.fromEntries(
      tokens.size.tokens.map((t) => [t.name, t.value]),
    );
    expect(byName["control-height"]).toBe("36px");
    expect(byName["control-height-sm"]).toBe("36px");
    expect(byName["panel-width"]).toBe("440px");
    const chat = tokens.color.tokens.find((t) => t.name === "chat-list");
    expect(chat?.value.light).toBe("#f9faf9");
  });

  it("globals.css carries the same control height, panel width and chat-list colour", () => {
    const css = readFileSync(globalsPath, "utf8");
    expect(css).toContain("--spacing-ggc-control-height: 36px;");
    expect(css).toContain("--spacing-ggc-control-height-sm: 36px;");
    expect(css).toContain("--spacing-ggc-panel-width: 440px;");
    expect(css).toContain("--color-ggc-chat-list: #f9faf9;");
  });
});
