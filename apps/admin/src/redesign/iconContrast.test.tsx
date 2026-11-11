// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The rail's day and night switch reads the theme; no provider is mounted here.
vi.mock("@/context/ThemeContext", () => ({
  useTheme: () => ({
    theme: "light",
    hasExplicitPreference: false,
    toggleTheme: () => {},
  }),
}));

import AuthPasswordField from "./auth/AuthPasswordField";
import ErrorState from "./errors/ErrorState";
import StateBox from "./brands/StateBox";
import NeedsYouToday from "./dashboard/NeedsYouToday";
import type { DashboardTask } from "./dashboard/dashboardModel";
import FrameDock from "./frame/FrameDock";
import { FRAME_SECTIONS } from "./frame/frameNav";
import FrameRail from "./frame/FrameRail";
import PageHeader, { type PageHeaderTile } from "./PageHeader";
import {
  contrastRatio,
  drawnColour,
  ggcColour,
  type Theme,
} from "./testing/themeColours";
import { IconButton } from "./ui/Button";
import ChipsInput from "./ui/ChipsInput";
import ProofPhoto from "./ui/ProofPhoto";
import StateBlock from "./ui/StateBlock";

afterEach(() => {
  cleanup();
});

/**
 * #5739 I1: an icon that stands alone, with no words beside it that carry its
 * meaning, is a graphical object, so it needs 3:1 against what it sits on
 * (WCAG 1.4.11), in light and in dark. Its colour is the nearest `text-`
 * colour above it (icons draw in `currentColor`); its background is the
 * nearest `bg-` colour above it, or the frame's `surface` panel when nothing
 * between sets one.
 */
const THEMES: readonly Theme[] = ["light", "dark"];

/** The nearest `part` colour at or above `from`, or null when none sets one. */
function nearest(from: Element, part: "text" | "bg", theme: Theme) {
  for (let at: Element | null = from; at; at = at.parentElement) {
    try {
      return drawnColour(at, part, theme);
    } catch {
      // No colour for this part on this element: look further up.
    }
  }
  return null;
}

/**
 * `ground` is the element whose background the icon is drawn over, when that
 * is not one of its ancestors (the password eye sits on top of the input).
 */
function iconContrast(svg: Element, theme: Theme, ground?: Element): number {
  const ink = nearest(svg, "text", theme);
  if (!ink) throw new Error("no text colour above the icon");
  const under =
    (ground ? drawnColour(ground, "bg", theme) : null) ??
    nearest(svg, "bg", theme) ??
    ggcColour("surface", theme);
  return contrastRatio(ink, under);
}

function expectStandaloneIcons(ui: ReactElement, label: string, count: number) {
  const { container, unmount } = render(ui);
  const icons = [...container.querySelectorAll("svg")];
  expect(icons, `${label}: icons`).toHaveLength(count);
  for (const svg of icons) {
    for (const theme of THEMES) {
      expect(
        iconContrast(svg, theme),
        `${label} in ${theme}`,
      ).toBeGreaterThanOrEqual(3);
    }
  }
  unmount();
}

const TILES: readonly PageHeaderTile[] = [
  "accent",
  "info",
  "warning",
  "danger",
  "gold",
  "violet",
  "plus",
];

const TASK = (tone: DashboardTask["tone"]): DashboardTask => ({
  key:
    tone === "warning"
      ? "withdrawals"
      : tone === "info"
        ? "missing-claims"
        : "held",
  tone,
  title: `A ${tone} task`,
  detail: "1 request",
  amount: "",
  action: { label: "Review", href: "/withdraw", primary: true },
});

describe("standalone icons meet 3:1 in light and dark (#5739 I1)", () => {
  it.each(TILES)("given the page header's %s tile > then its icon", (tile) => {
    expectStandaloneIcons(
      <PageHeader title="Page" icon="warning" tile={tile} />,
      `header ${tile}`,
      1,
    );
  });

  it("given the empty, filtered-empty and could-not-load boxes > then their icons", () => {
    expectStandaloneIcons(
      <StateBlock variant="empty" title="Nothing yet" />,
      "empty",
      1,
    );
    expectStandaloneIcons(
      <StateBlock variant="empty" title="No match" onClearFilters={() => {}} />,
      "filtered empty",
      1,
    );
    expectStandaloneIcons(
      <StateBlock
        variant="error"
        what="brands"
        reason="Timed out"
        onRetry={() => {}}
      />,
      "could not load",
      1,
    );
    expectStandaloneIcons(
      <StateBox icon="crossCircle" title="Could not load brands" />,
      "brands state box",
      1,
    );
  });

  it("given the access denied and not found pages > then their tile icons", () => {
    expectStandaloneIcons(
      <ErrorState
        icon="lock"
        title="You do not have access"
        lines={["Ask an admin."]}
      />,
      "error page",
      1,
    );
  });

  it("given the phone dock, open section and resting > then every section icon", () => {
    const primary = FRAME_SECTIONS.slice(0, 4);
    const more = FRAME_SECTIONS.slice(4);
    expectStandaloneIcons(
      <FrameDock
        primary={primary}
        more={more}
        currentSection={primary[1].key}
        openSheet={null}
        hidden={false}
        onOpen={() => {}}
      />,
      "dock",
      5,
    );
  });

  it("given the dashboard's task tiles > then each tone's icon", () => {
    expectStandaloneIcons(
      <NeedsYouToday
        tasks={[TASK("warning"), TASK("info"), TASK("neutral")]}
        checking={false}
        rereading={false}
        failures={[]}
        totalSources={3}
        onRetry={() => {}}
        open
        onToggle={() => {}}
      />,
      "needs you today",
      // The heading's alert tile, the fold chevron, then one tile per task.
      5,
    );
  });

  it("given the icon-only button looks > then plain, bordered and muted icons", () => {
    expectStandaloneIcons(
      <IconButton label="Close" icon="close" />,
      "plain",
      1,
    );
    expectStandaloneIcons(
      <IconButton label="More actions" icon="more" bordered />,
      "bordered",
      1,
    );
    expectStandaloneIcons(
      <IconButton label="Close panel" icon="close" bordered muted />,
      "bordered muted",
      1,
    );
  });

  it("given the rail, one section pressed and the rest resting > then every section icon, the day and night switch and Collapse", () => {
    // The rail sits on the frame's page colour, outside the surface panel
    // (AdminFrame), so the test draws it there.
    expectStandaloneIcons(
      <div className="bg-ggc-page">
        <FrameRail
          sections={FRAME_SECTIONS}
          shownSection={FRAME_SECTIONS[1].key}
          menuCollapsed={false}
          hasMenu
          onPick={() => {}}
          onToggleMenu={() => {}}
        />
      </div>,
      "rail",
      // Every section, Collapse and the day and night switch, which draws
      // both its moon and its sun and lets the page's dark class pick one.
      FRAME_SECTIONS.length + 3,
    );
  });

  it("given the sign-in password eye, hidden and shown > then it reads on the field it sits on", () => {
    // The eye button is drawn over the input, so its ground is the field.
    const { container } = render(
      <AuthPasswordField label="Password" value="" onChange={() => {}} />,
    );
    const field = container.querySelector("input") as Element;
    const eye = () => container.querySelector("button svg") as Element;
    for (const state of ["hidden", "shown"]) {
      for (const theme of THEMES) {
        expect(
          iconContrast(eye(), theme, field),
          `eye ${state} in ${theme}`,
        ).toBeGreaterThanOrEqual(3);
      }
      fireEvent.click(
        screen.getByRole("button", { name: /^(Show|Hide) password$/ }),
      );
    }
  });

  it("given the other icon-only controls drawn outside IconButton > then the chip remove and the proof save icons", () => {
    expectStandaloneIcons(
      <ChipsInput
        label="Search words"
        values={["nike", "shoe"]}
        onChange={() => {}}
      />,
      "chip remove",
      2,
    );
    const photo = { key: "a", label: "Order page", src: "/a.png" };
    expectStandaloneIcons(
      <ProofPhoto photos={[photo]} />,
      "proof save link",
      1,
    );
    expectStandaloneIcons(
      <ProofPhoto photos={[photo]} onSave={() => {}} />,
      "proof save button",
      1,
    );
  });

  it("given a faint icon on its tile > then the check fails it, so it can tell", () => {
    const { container } = render(
      <span className="bg-ggc-surface text-ggc-ink-disabled">
        <svg />
      </span>,
    );
    const svg = container.querySelector("svg") as Element;
    expect(iconContrast(svg, "light")).toBeLessThan(3);
  });
});
