// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import StatusPill from "./StatusPill";
import {
  personRoleLabel,
  STATUS_TONE_CLASSES,
  STATUS_TONES,
  type StatusName,
  type StatusTone,
} from "./statusTones";

afterEach(() => {
  cleanup();
});

describe("redesign StatusPill", () => {
  it("says every registered state in words, on its token pair", () => {
    for (const status of Object.keys(STATUS_TONES) as StatusName[]) {
      render(<StatusPill status={status} />);
      const pill = screen.getByText(status);
      expect(pill.className).toContain(
        STATUS_TONE_CLASSES[STATUS_TONES[status]],
      );
      expect(pill.className).toContain("text-ggc-caption");
      expect(pill.className).toContain("font-medium");
      expect(pill.className).toContain("rounded-ggc-pill");
      cleanup();
    }
  });

  it("given a sub line > then one caption fact 2px under the pill", () => {
    render(<StatusPill status="Approved" sub="Not paid yet" />);
    const sub = screen.getByText("Not paid yet");
    expect(sub.className).toContain("text-ggc-caption");
    expect(sub.className).toContain("text-ggc-ink-faint");
    expect(sub.parentElement?.className).toContain("gap-0.5");
  });

  it("given no sub line > then just the pill", () => {
    const { container } = render(<StatusPill status="Paid" />);
    expect(container.children).toHaveLength(1);
    expect(container.firstElementChild?.textContent).toBe("Paid");
  });

  it("gives Needs review the notice-line border, and no other pill a border", () => {
    expect(STATUS_TONE_CLASSES.review).toContain("border-ggc-notice-line");
    for (const [tone, classes] of Object.entries(STATUS_TONE_CLASSES)) {
      if (tone !== "review") expect(classes).not.toContain("border");
    }
    expect(STATUS_TONES["Needs review"]).toBe("review");
  });

  it("has an unknown tone for a state the page could not check, drawn in the warning pair and never the positive one", () => {
    expect(STATUS_TONE_CLASSES.unknown).toContain("bg-ggc-warning-soft");
    expect(STATUS_TONE_CLASSES.unknown).not.toContain("accent");
    render(<StatusPill label="Could not check 1 of 3" tone="unknown" />);
    expect(screen.getByText("Could not check 1 of 3").className).toContain(
      STATUS_TONE_CLASSES.unknown,
    );
  });

  it("renders a free-text neutral pill for a partner source or admin", () => {
    // D4: role word first, then the person's name ("Admin · krit.s").
    const label = personRoleLabel("admin", "krit.s");
    expect(label).toBe("Admin · krit.s");
    render(<StatusPill label={label} tone="neutral" />);
    expect(screen.getByText("Admin · krit.s").className).toContain(
      "bg-ggc-subtle text-ggc-ink-muted",
    );
  });
});

describe("redesign status tones", () => {
  it("draws the guide's settled pairs", () => {
    expect(STATUS_TONES.New).toBe("info");
    expect(STATUS_TONES.Submitted).toBe("neutral");
    expect(STATUS_TONES.Approved).toBe("positive");
    expect(STATUS_TONES.Giveaway).toBe("positive");
    expect(STATUS_TONES.Prize).toBe("gold");
    expect(STATUS_TONES.Compensation).toBe("violet");
    expect(STATUS_TONES["GoGoPass Plus"]).toBe("plus");
    expect(STATUS_TONES.Freeze).toBe("danger");
  });

  it("applies the #3507 open-question picks", () => {
    expect(STATUS_TONE_CLASSES.danger).toBe(
      "bg-ggc-danger-soft text-ggc-danger-strong",
    );
    expect(STATUS_TONES.Rejected).toBe("danger");
    expect(STATUS_TONES.Frozen).toBe("danger");
    expect(STATUS_TONES.Pending).toBe("warning");
    expect(STATUS_TONES.Returned).toBe("returned");
    expect(STATUS_TONE_CLASSES.returned).toBe("bg-ggc-line text-ggc-ink");
    // Expired uses the `subtle` token, not the off-token #EEF1EF.
    expect(STATUS_TONES.Expired).toBe("neutral");
    expect(STATUS_TONES.Unverified).toBe("warning");
    expect(STATUS_TONES.GoGoQuest).toBe("info");
    expect(STATUS_TONES.Referral).toBe("plus");
  });

  it("draws the approved Brands (Page 6) pills", () => {
    const tones = STATUS_TONES as Record<string, string | undefined>;
    expect(tones.Live).toBe("positive");
    expect(tones.Inactive).toBe("neutral");
    expect(tones["Waiting for review"]).toBe("info");
    expect(tones.Paused).toBe("warning");
    expect(tones["Not chosen yet"]).toBe("warning");
    expect(tones["Main link"]).toBe("dark");
    expect(tones["Top brand"]).toBe("gold");
    // The dark tag is `ink` filled with white text, not a soft pair.
    expect((STATUS_TONE_CLASSES as Record<string, string>).dark).toBe(
      "bg-ggc-ink text-ggc-on-accent",
    );
  });

  it("folds the draft's Hidden by partner and Cashback not allowed into Paused and Inactive", () => {
    // Owner, 22 Oct 2026: Paused replaces Hidden by partner, and a programme
    // that can't go live is Inactive with the reason on the line under it.
    expect(Object.keys(STATUS_TONES)).not.toContain("Hidden by partner");
    expect(Object.keys(STATUS_TONES)).not.toContain("Cashback not allowed");
  });

  // #4350 (D4, "as recommended"): every new word on the card, one test each,
  // with its one tone. The tones are the ones merged with the words in #4874;
  // where a board draws a word in another pair, status-language.md says so.
  it.each(Object.entries(CARD_4350_WORDS))(
    "%s is a registered pill on the %s pair, drawn in its words",
    (word, tone) => {
      const status = word as StatusName;
      expect(Object.keys(STATUS_TONES)).toContain(word);
      expect(STATUS_TONES[status]).toBe(tone);
      render(<StatusPill status={status} />);
      const pill = screen.getByText(word);
      // The exact class set: the pill's own classes and this tone's pair,
      // nothing from another tone (the review pair's border included).
      expect(classTokens(pill)).toEqual(
        [...PILL_TOKENS, ...STATUS_TONE_CLASSES[tone].split(" ")].sort(),
      );
    },
  );

  it("names each #4350 word once, and keeps every word that was there before", () => {
    const names = Object.keys(STATUS_TONES);
    // A word named twice compiles under vitest (the last tone wins), so
    // read the source: each word is written once, and none is lost.
    const written = statusToneKeysInSource();
    expect(
      written.filter((key, index) => written.indexOf(key) !== index),
    ).toEqual([]);
    expect(written).toEqual(names);
    expect(names).toEqual(expect.arrayContaining(Object.keys(CARD_4350_WORDS)));
    expect(names).toEqual(expect.arrayContaining(PAGES_1_TO_6_WORDS));
    // The card's 20 words plus Incomplete (option A, 10 Nov 2026); Live was
    // already a Brands (Page 6) pill.
    expect(Object.keys(CARD_4350_WORDS)).toHaveLength(21);
    expect(names).toHaveLength(PAGES_1_TO_6_WORDS.length + 20);
  });

  it("personRoleLabel puts the role word before the name (D4)", () => {
    expect(personRoleLabel("admin", "krit.s")).toBe("Admin · krit.s");
    expect(personRoleLabel("superadmin", "ploy.k")).toBe(
      "Super Admin · ploy.k",
    );
    // Staff never see the API rank "approver"; the pill says Approver.
    expect(personRoleLabel("approver", "mali.t")).toBe("Approver · mali.t");
    expect(personRoleLabel("support", "nuch")).toBe("Support · nuch");
    expect(personRoleLabel("viewer", "guest")).toBe("Viewer · guest");
  });

  it("only ever names guide tokens", () => {
    for (const classes of Object.values(STATUS_TONE_CLASSES)) {
      for (const token of classes.split(" ")) {
        expect(token === "border" || token.includes("-ggc-")).toBe(true);
      }
    }
  });
});

/**
 * The status words card #4350 lists (its Scope), each with its one tone.
 * Every row is a test of its own above.
 */
const CARD_4350_WORDS: Record<string, StatusTone> = {
  Showing: "positive",
  "Starts later": "info",
  Ended: "neutral",
  "Needs a picture": "warning",
  "Switched off": "neutral",
  Live: "positive",
  Draft: "neutral",
  Archived: "neutral",
  Running: "positive",
  "Not final": "neutral",
  Incomplete: "warning",
  Locked: "danger",
  "Prizes sent": "positive",
  "Free trial": "info",
  "Payment failed": "warning",
  "Waiting for approval": "info",
  "Waiting for payment": "warning",
  Waiting: "info",
  Following: "info",
  Muted: "neutral",
  Blocked: "danger",
};

/** The pills of the approved Pages 1 to 6, from before #4350. */
const PAGES_1_TO_6_WORDS = [
  "New",
  "Tracking",
  "Submitted",
  "Approved",
  "Paid",
  "Rejected",
  "Pending",
  "Needs review",
  "Awaiting details",
  "Expired",
  "Returned",
  "Verified",
  "Unverified",
  "Prize",
  "Giveaway",
  "Compensation",
  "Scheduled",
  "Now",
  "Freeze",
  "GoGoPass Plus",
  "Gold tier",
  "Frozen",
  "Unfrozen",
  "Affiliate",
  "Missing claim",
  "GoGoQuest",
  "Referral",
  "Done",
  "Default",
  "Active",
  "Can withdraw",
  "Monthly",
  "From the last tap",
  "Undone",
  "Live",
  "Inactive",
  "Waiting for review",
  "Paused",
  "Not chosen yet",
  "Main link",
  "Top brand",
];

/** A pill's own classes (no dot, not slim), before its tone's pair. */
const PILL_TOKENS = [
  "inline-flex",
  "w-fit",
  "items-center",
  "whitespace-nowrap",
  "rounded-ggc-pill",
  "text-ggc-caption",
  "font-medium",
  "px-2",
  "py-0.5",
];

function classTokens(element: HTMLElement): string[] {
  return element.className.split(/\s+/).filter(Boolean).sort();
}

/** The words as `statusTones.ts` writes them in STATUS_TONES, in order. */
function statusToneKeysInSource(): string[] {
  const source = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "statusTones.ts"),
    "utf8",
  );
  const start = source.indexOf("export const STATUS_TONES = {");
  const end = source.indexOf("} as const satisfies", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return [
    ...source
      .slice(start, end)
      .matchAll(/^\s+(?:"([^"]+)"|([A-Za-z][\w]*)):\s*"/gm),
  ].map((match) => match[1] ?? match[2]);
}
