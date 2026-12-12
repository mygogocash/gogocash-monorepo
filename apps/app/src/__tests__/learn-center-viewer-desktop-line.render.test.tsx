import { createElement } from "react";
import { act, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The Learn Center viewer across the desktop line (1024): slice 1.4, item 26.
 * Below the line it is a bottom sheet (design B), from the line up a centered
 * card (design C). A window that crosses the line while a guide is open (a
 * foldable opened, a tablet turned, a browser resized) changes the design but
 * keeps the same page: the web content is not drawn again, so the guide does
 * not reload and keeps its scroll and in-page navigation.
 */
const screenSize = vi.hoisted(() => ({ width: 390 }));
/** How many times the guide's web content was mounted and unmounted. */
const page = vi.hoisted(() => ({ mounts: 0, unmounts: 0 }));

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({
      fontScale: 1,
      height: 844,
      scale: 1,
      width: screenSize.width,
    }),
  };
});
vi.mock("react-native-safe-area-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-native-safe-area-context")>()),
  useSafeAreaInsets: () => ({ bottom: 0, left: 0, right: 0, top: 0 }),
}));
vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: () => true,
}));
// The web content counts its mounts: a second mount is a reload of the page.
vi.mock("@mobile/components/GuideWebContent", async () => {
  const { createElement: draw, useEffect } =
    await vi.importActual<typeof import("react")>("react");
  return {
    GuideWebContent: ({ url }: { url: string }) => {
      useEffect(() => {
        page.mounts += 1;
        return () => {
          page.unmounts += 1;
        };
      }, []);
      return draw("div", { "data-testid": "guide-page", "data-url": url });
    },
  };
});

import { LearnCenterViewer } from "@mobile/components/LearnCenterViewer";

const GUIDE_URL = "https://guide.example.com/learn-center/how-to-shopping";

/** Redraws the viewer after each width change, as a fold or a rotation does. */
function drawViewer(width: number) {
  const viewer = () =>
    createElement(LearnCenterViewer, { onClose: () => {}, url: GUIDE_URL });
  screenSize.width = width;
  const view = render(viewer());
  return {
    resizeTo(next: number) {
      screenSize.width = next;
      act(() => view.rerender(viewer()));
    },
  };
}

/**
 * The viewer's design: its frame's height (the sheet is 88% tall, the card
 * 86%), and its parts, top to bottom: the guide's page, the grabber (a part
 * with no words), or the words a part holds.
 */
function design() {
  const dialog = screen.getByRole("dialog", { name: "Learn Center" });
  const parts = Array.from(dialog.children).map((part) => {
    if (within(part as HTMLElement).queryByTestId("guide-page")) return "page";
    return part.textContent?.trim() || "grabber";
  });
  return { height: getComputedStyle(dialog).height, parts };
}

const SHEET = {
  height: "88%",
  parts: ["grabber", "Learn CenterOpen in browser", "page"],
};
const CARD = {
  height: "86%",
  parts: ["Learn Center", "page", "Open in browser"],
};

beforeEach(() => {
  page.mounts = 0;
  page.unmounts = 0;
});

describe("Learn Center viewer across the desktop line (1024)", () => {
  it.each([
    [390, 1280, SHEET, CARD],
    [1280, 390, CARD, SHEET],
  ])(
    "a guide open at %i, then %i wide and back > the design follows the width, and the page is drawn once",
    (from, to, before, after) => {
      const viewer = drawViewer(from);
      expect(design()).toEqual(before);
      expect(page.mounts).toBe(1);

      viewer.resizeTo(to);
      expect(design()).toEqual(after);

      viewer.resizeTo(from);
      expect(design()).toEqual(before);
      expect(page).toEqual({ mounts: 1, unmounts: 0 });
      expect(screen.getByTestId("guide-page").dataset.url).toBe(GUIDE_URL);
    },
  );

  it.each([
    [1023, SHEET],
    [1024, CARD],
  ])("a guide open at %i wide > the design as before", (width, expected) => {
    drawViewer(width);

    expect(design()).toEqual(expected);
  });
});
