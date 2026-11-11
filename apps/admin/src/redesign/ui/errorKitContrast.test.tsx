// @vitest-environment happy-dom
/**
 * The error kit in both colour schemes (#5710 E1): every word each case draws,
 * in the inline line and in a toast, reaches 4.5:1 against what it sits on,
 * with the light values and with the `.dark` values in `globals.css`. The
 * kit draws only `ggc` tokens, so a case that picks an unreadable pair, or a
 * colour with no token, fails here.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ErrorLine from "./ErrorLine";
import ToastStack from "./ToastStack";
import { EmptyAnswerError } from "./errorCases";

const css = readFileSync(resolve(__dirname, "../../app/globals.css"), "utf8");

/** `--color-ggc-<name>: #hex;` in one block of the stylesheet. */
function colours(block: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of block.matchAll(/--color-ggc-([\w-]+):\s*([^;]+);/g)) {
    out.set(m[1], m[2].trim());
  }
  return out;
}

const darkStart = css.indexOf(".dark {");
const LIGHT = colours(css.slice(0, darkStart));
const DARK = colours(css.slice(darkStart, css.indexOf("}", darkStart)));

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`not a plain hex colour: ${hex}`);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(m[1].slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The colour token a class names, when `globals.css` has one by that name. */
function tokenIn(el: Element, prefix: "text" | "bg"): string | null {
  for (const cls of (el.getAttribute("class") ?? "").split(/\s+/)) {
    if (/^(?:[\w-]+:)/.test(cls)) continue; // dark:, hover:, disabled: and the like
    const m = new RegExp(`^${prefix}-ggc-([\\w-]+)$`).exec(cls);
    if (m && LIGHT.has(m[1])) return m[1];
  }
  return null;
}

function nearest(el: Element, prefix: "text" | "bg"): string | null {
  for (let at: Element | null = el; at; at = at.parentElement) {
    const token = tokenIn(at, prefix);
    if (token) return token;
  }
  return null;
}

/** Every element that draws words of its own, with its text and ground tokens. */
function wordPairs(root: Element): { words: string; fg: string; bg: string }[] {
  const out: { words: string; fg: string; bg: string }[] = [];
  for (const el of [root, ...root.querySelectorAll("*")]) {
    // A stylesheet sits beside the line. Its text is not a word of the line.
    if (el.closest("svg") || el.closest(".sr-only") || el.closest("style")) {
      continue;
    }
    const own = [...el.childNodes]
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent ?? "")
      .join("")
      .trim();
    if (!own) continue;
    const fg = nearest(el, "text");
    // The line sits on the page's main panel, which is `surface`.
    const bg = nearest(el, "bg") ?? "surface";
    expect(fg, `"${own}" has no ggc text colour`).not.toBeNull();
    out.push({ words: own, fg: fg!, bg });
  }
  return out;
}

const answer = (status: number, data: unknown = "", headers = {}) => ({
  status,
  data,
  headers,
});

const CASES: [string, unknown][] = [
  ["validation", answer(400, { message: "name should not be empty" })],
  ["refused", answer(403, { message: "Outside your markets." })],
  ["not found", answer(404, { message: "Offer not found" })],
  ["conflict", answer(409, "")],
  ["rate limited", answer(429, "", { "retry-after": "9" })],
  [
    "server",
    answer(503, {
      message: "Giving rewards from a list is switched off.",
      code: "REWARD_BATCH_DISABLED",
    }),
  ],
  [
    "server, may have saved",
    answer(500, { message: "Media write committed without an owner result" }),
  ],
  [
    "still running",
    answer(409, { message: "Already in progress", code: "IN_FLIGHT" }),
  ],
  ["no answer", new EmptyAnswerError()],
  ["offline", new Error("Couldn't reach the server.")],
  ["session expired", answer(401, "")],
];

const ACTIONS = {
  onRetry: () => {},
  onCheck: () => {},
  onReload: () => {},
  listHref: "/brands",
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("error kit contrast, light and dark (#5710)", () => {
  it.each(CASES)(
    "%s in the line > every word reaches 4.5:1",
    (label, error) => {
      vi.stubGlobal("navigator", { ...navigator, onLine: label !== "offline" });
      const { container } = render(<ErrorLine error={error} {...ACTIONS} />);
      const pairs = wordPairs(container);
      expect(pairs.length).toBeGreaterThan(1);
      for (const { words, fg, bg } of pairs) {
        for (const [scheme, set] of [
          ["light", LIGHT],
          ["dark", DARK],
        ] as const) {
          const ratio = contrast(set.get(fg)!, set.get(bg)!);
          expect(
            ratio,
            `${label} (${scheme}): "${words}" ${fg} on ${bg} is ${ratio.toFixed(2)}:1`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    },
  );

  it.each(CASES)("%s in a toast > every word reaches 4.5:1", (label, error) => {
    vi.stubGlobal("navigator", { ...navigator, onLine: label !== "offline" });
    render(
      <ToastStack
        toasts={[
          {
            id: "t",
            tone: "error",
            subject: "Export of October payouts",
            error,
            ...ACTIONS,
          },
        ]}
        onDismiss={() => {}}
      />,
    );
    const toast = document.querySelector("[data-toast]")!;
    const pairs = wordPairs(toast);
    expect(pairs.length).toBeGreaterThan(1);
    // The subject that names what failed is checked too.
    expect(pairs.map((pair) => pair.words)).toContain(
      "Export of October payouts",
    );
    for (const { words, fg, bg } of pairs) {
      for (const [scheme, set] of [
        ["light", LIGHT],
        ["dark", DARK],
      ] as const) {
        const ratio = contrast(set.get(fg)!, set.get(bg)!);
        expect(
          ratio,
          `${label} toast (${scheme}): "${words}" ${fg} on ${bg} is ${ratio.toFixed(2)}:1`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("an info toast > every word reaches 4.5:1", () => {
    render(
      <ToastStack
        toasts={[
          { id: "i", tone: "info", title: "Export ready", text: "brands.csv" },
        ]}
        onDismiss={() => {}}
      />,
    );
    for (const { words, fg, bg } of wordPairs(
      document.querySelector("[data-toast]")!,
    )) {
      for (const set of [LIGHT, DARK]) {
        expect(
          contrast(set.get(fg)!, set.get(bg)!),
          words,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("the line that says more errors wait > every word reaches 4.5:1", () => {
    const err = (id: string) => ({
      id,
      tone: "error" as const,
      subject: `Export ${id}`,
      error: new EmptyAnswerError(),
    });
    render(
      <ToastStack
        toasts={[err("a"), err("b"), err("c"), err("d")]}
        onDismiss={() => {}}
      />,
    );
    const line = screen.getByText(
      "1 more message is waiting. Close one to see it.",
    );
    const pairs = wordPairs(line.parentElement!).filter(
      (pair) => pair.words === line.textContent,
    );
    expect(pairs).toHaveLength(1);
    for (const { words, fg, bg } of pairs) {
      for (const set of [LIGHT, DARK]) {
        expect(
          contrast(set.get(fg)!, set.get(bg)!),
          words,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("the dark block really has dark values for the kit's tokens", () => {
    for (const token of [
      "surface",
      "danger",
      "ink-muted",
      "ink-faint",
      "notice",
      "notice-ink",
    ]) {
      expect(DARK.get(token), token).toMatch(/^#[0-9a-f]{6}$/i);
      expect(DARK.get(token)).not.toBe(LIGHT.get(token));
    }
  });
});
