import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * v2 Home ads carousel vs real CMS images (owner-approved native iOS pass
 * 2026-09-27): staging slot 2 is a 6000x3375 PNG of about 9.6 MB that loads
 * very slowly or not at all, so slide 2 of 3 sat as an empty grey card with
 * its dot still in the pager. A slide shows a shimmer while its image loads
 * and leaves the carousel (with its dot) when the image errors or decodes to
 * nothing, so members never see an empty card. The CMS data is untouched.
 */

const { imageRenders } = vi.hoisted(() => ({
  imageRenders: new Map<string, Record<string, unknown>>(),
}));

// A test double that records what each slide hands expo-image, so a test can
// fire the load, error or zero-size result a real CDN would produce.
vi.mock("expo-image", async () => {
  const { createElement } = await import("react");
  const { View } = await import("react-native");
  const Image = (props: Record<string, unknown>) => {
    const key = String(props.recyclingKey);
    imageRenders.set(key, props);
    return createElement(View, { testID: `hero-image:${key}` });
  };
  Image.prefetch = vi.fn(async () => true);
  return { Image };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useRouter: () => ({ navigate: vi.fn(), push: vi.fn() }),
  };
});

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: true, ready: true }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => null,
}));

import type { HomeHeroBanner } from "@mobile/account/homeBannerResource";
import { HomeV2HeroCarousel } from "@mobile/screens/home/HomeV2HeroCarousel";

beforeEach(() => {
  imageRenders.clear();
});

const uri = (id: string) => `https://cdn.test/${id}.png`;

const banner = (id: string): HomeHeroBanner => ({
  id,
  href: "/coupons",
  linkKind: "app",
  placement: "main",
  imageUri: uri(id),
});

type FiberNode = {
  memoizedProps?: { onLayout?: (event: unknown) => void };
  return?: FiberNode | null;
};

/** happy-dom never lays out: hand the carousel root its phone width. */
function layOut(element: HTMLElement, width = 402) {
  const fiberKey = Object.keys(element).find((key) => key.startsWith("__reactFiber$"));
  if (!fiberKey) throw new Error("Missing React fiber");
  let fiber: FiberNode | null = (element as unknown as Record<string, FiberNode>)[fiberKey];
  while (fiber) {
    const handler = fiber.memoizedProps?.onLayout;
    if (typeof handler === "function") {
      act(() => handler({ nativeEvent: { layout: { height: 240, width, x: 0, y: 0 } } }));
      return;
    }
    fiber = fiber.return ?? null;
  }
  throw new Error("Missing onLayout");
}

function renderCarousel(banners: readonly HomeHeroBanner[]) {
  const view = render(<HomeV2HeroCarousel aspectRatio={16 / 9} banners={banners} />);
  layOut(screen.getByTestId("home-v2-hero-carousel"));
  return view;
}

function imageProps(id: string): Record<string, unknown> {
  const props = imageRenders.get(uri(id));
  if (!props) throw new Error(`No image rendered for ${id}`);
  return props;
}

function loadImage(id: string, width = 1920, height = 1080) {
  const onLoad = imageProps(id).onLoad as ((event: unknown) => void) | undefined;
  expect(typeof onLoad, `${id} has no onLoad`).toBe("function");
  act(() =>
    onLoad?.({ cacheType: "none", source: { height, mediaType: "image/png", url: uri(id), width } }),
  );
}

function failImage(id: string) {
  const onError = imageProps(id).onError as ((event: unknown) => void) | undefined;
  expect(typeof onError, `${id} has no onError`).toBe("function");
  act(() => onError?.({ error: "The image could not be decoded" }));
}

const slideIds = () =>
  screen.queryAllByTestId(/^hero-image:/).map((node) =>
    node.getAttribute("data-testid")?.replace(`hero-image:https://cdn.test/`, "").replace(".png", ""),
  );

/** The pager is the carousel root's second child; one dot per rendered slide. */
function dotCount(): number {
  const root = screen.getByTestId("home-v2-hero-carousel");
  return root.children.length > 1 ? (root.children[1]?.children.length ?? 0) : 0;
}

const loadingSlides = () => screen.queryAllByTestId(/^home-v2-hero-slide-loading:/);

describe("Home v2 ads carousel image states", () => {
  it("shows a shimmer on every slide while its image loads, then reveals the image", () => {
    renderCarousel([banner("a"), banner("b"), banner("c")]);
    expect(slideIds()).toEqual(["a", "b", "c"]);
    expect(loadingSlides()).toHaveLength(3);
    // The slot still announces nothing new: the shimmer is decorative.
    for (const node of loadingSlides()) expect(node.getAttribute("aria-hidden")).toBe("true");

    loadImage("a");
    expect(screen.queryByTestId("home-v2-hero-slide-loading:a")).toBeNull();
    expect(screen.getByTestId("home-v2-hero-slide-loading:b")).toBeTruthy();
  });

  it("never blocks the carousel on one slow image: the others reveal and it keeps its slide", () => {
    renderCarousel([banner("a"), banner("b"), banner("c")]);
    loadImage("a");
    loadImage("c");
    expect(slideIds()).toEqual(["a", "b", "c"]);
    expect(dotCount()).toBe(3);
    expect(loadingSlides().map((node) => node.getAttribute("data-testid"))).toEqual([
      "home-v2-hero-slide-loading:b",
    ]);
  });

  it("drops a slide and its dot when its image fails to load", () => {
    renderCarousel([banner("a"), banner("b"), banner("c")]);
    failImage("b");
    expect(slideIds()).toEqual(["a", "c"]);
    expect(dotCount()).toBe(2);
  });

  it("drops a slide whose image decodes to zero size (an empty upload)", () => {
    renderCarousel([banner("a"), banner("b"), banner("c")]);
    loadImage("b", 0, 0);
    expect(slideIds()).toEqual(["a", "c"]);
    expect(dotCount()).toBe(2);
  });

  it("hides the pager when only one slide survives, and renders nothing when none does", () => {
    renderCarousel([banner("a"), banner("b")]);
    failImage("a");
    expect(slideIds()).toEqual(["b"]);
    expect(dotCount()).toBe(0);
    failImage("b");
    expect(screen.queryByTestId("home-v2-hero-carousel")).toBeNull();
  });

  it("gives a slide a fresh chance when the CMS swaps in a new image", () => {
    const view = renderCarousel([banner("a"), banner("b")]);
    failImage("b");
    expect(slideIds()).toEqual(["a"]);
    const reuploaded: HomeHeroBanner = { ...banner("b"), imageUri: uri("b2") };
    view.rerender(<HomeV2HeroCarousel aspectRatio={16 / 9} banners={[banner("a"), reuploaded]} />);
    expect(slideIds()).toEqual(["a", "b2"]);
    expect(dotCount()).toBe(2);
  });
});
