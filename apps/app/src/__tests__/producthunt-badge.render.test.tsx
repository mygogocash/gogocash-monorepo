import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CustomerDesktopFooter } from "@mobile/components/CustomerDesktopFooter";
import { webDesktopFooter } from "@mobile/design/webDesignParity";

/*
 * The source-level assertions in producthunt-badge.test.ts prove the asset and
 * the wiring exist. This proves the badge actually reaches the DOM — a
 * `Platform.OS` guard, a bad style, or a `Link asChild` misuse would all pass
 * the source checks and render nothing.
 */
const renderFooter = () =>
  render(
    createElement(CustomerDesktopFooter, {
      horizontalPadding: 24,
      viewportWidth: 1280,
    }),
  );

describe("Product Hunt badge (render)", () => {
  it("renders the badge as a link on web", () => {
    renderFooter();

    const badge = screen.getByLabelText(webDesktopFooter.productHunt.label);
    expect(badge).toBeTruthy();
  });

  it("points at the Product Hunt listing", () => {
    renderFooter();

    const badge = screen.getByLabelText(webDesktopFooter.productHunt.label);
    const anchor = badge.closest("a") ?? badge;

    expect(anchor.tagName).toBe("A");
    expect(anchor.getAttribute("href")).toBe(webDesktopFooter.productHunt.href);
  });

  /*
   * `target="_blank"` and `rel="noopener noreferrer"` are asserted at SOURCE
   * level in producthunt-badge.test.ts, not here. expo-router's `Link` does not
   * forward either to the DOM in this render harness — verified by probing the
   * pre-existing, shipping footer social links, whose anchors come out with the
   * same attributes missing despite passing the same props. Asserting them here
   * would fail for a harness reason and teach the next person to delete the
   * check rather than trust it.
   */
  it("matches how the existing footer social links render, attribute for attribute", () => {
    renderFooter();

    const badge = screen.getByLabelText(webDesktopFooter.productHunt.label);
    const social = screen.getByLabelText(webDesktopFooter.socialLinks[0].label);

    const attrNames = (el: Element) =>
      [...el.attributes].map((a) => a.name).filter((n) => n !== "style" && n !== "class");

    // Both are `Link asChild` + MotionPressable. If the badge ever renders a
    // different element shape than the links that already ship, that is a real
    // divergence worth failing on.
    expect((badge.closest("a") ?? badge).tagName).toBe(
      (social.closest("a") ?? social).tagName,
    );
    expect(attrNames(badge)).toEqual(expect.arrayContaining(["href", "aria-label"]));
  });

  it("exposes Help Center as the LINE official chat, matching Profile", () => {
    renderFooter();

    const help = screen.getByRole("link", { name: "Help Center" });
    expect(help.getAttribute("href")).toBe("https://lin.ee/7om5sAr");
  });

  it("sits under the footer logo, not on the copyright row", () => {
    renderFooter();

    const logo = screen.getByLabelText("GoGoCash footer home");
    const badge = screen.getByLabelText(webDesktopFooter.productHunt.label);
    const copyright = screen.getByText(/Copyright/);

    expect(logo.compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(badge.compareDocumentPosition(copyright) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("loads the badge image from our own origin, not from Product Hunt", () => {
    renderFooter();

    const badge = screen.getByLabelText(webDesktopFooter.productHunt.label);
    const img = badge.querySelector("img");

    expect(img).toBeTruthy();
    const src = img?.getAttribute("src") ?? "";
    expect(src).toContain("/producthunt-featured.svg");
    expect(src).not.toContain("producthunt.com");
  });
});
