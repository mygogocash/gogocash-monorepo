// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";

import ErrorState from "./errors/ErrorState";
import StateBox from "./brands/StateBox";
import NeedsYouToday from "./dashboard/NeedsYouToday";
import type { DashboardTask } from "./dashboard/dashboardModel";
import FrameDock from "./frame/FrameDock";
import { FRAME_SECTIONS } from "./frame/frameNav";
import PageHeader, { type PageHeaderTile } from "./PageHeader";
import {
  contrastRatio,
  drawnColour,
  ggcColour,
  type Theme,
} from "./testing/themeColours";
import { IconButton } from "./ui/Button";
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

function iconContrast(svg: Element, theme: Theme): number {
  const ink = (() => {
    for (let at: Element | null = svg; at; at = at.parentElement) {
      try {
        return drawnColour(at, "text", theme);
      } catch {
        // No text colour on this element: look further up.
      }
    }
    throw new Error("no text colour above the icon");
  })();
  const ground = (() => {
    for (let at: Element | null = svg; at; at = at.parentElement) {
      try {
        return drawnColour(at, "bg", theme);
      } catch {
        // No background on this element: look further up.
      }
    }
    return ggcColour("surface", theme);
  })();
  return contrastRatio(ink, ground);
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
        failures={[]}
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
