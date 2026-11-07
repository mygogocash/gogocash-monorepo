// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import AuthShell from "./AuthShell";

const MARKUP_SUBTITLE =
  'Set a new password for <img src="x" onerror="alert(1)">.';

/**
 * Every page 81 subtitle goes through AuthShell, and the reset and invite
 * pages put the link's email in it. Markup there must stay text (#5109).
 */
describe("AuthShell", () => {
  afterEach(() => {
    cleanup();
  });

  it("subtitle > markup stays text and makes no element", () => {
    render(
      <AuthShell title="Reset password" subtitle={MARKUP_SUBTITLE}>
        <p>Form</p>
      </AuthShell>,
    );
    expect(screen.getByText(MARKUP_SUBTITLE)).toBeInTheDocument();
    expect(document.querySelector("img[src='x']")).toBeNull();
  });

  // The sign-in pages sit outside the frame, whose <main> every other page
  // shares; without their own, an agent or a screen reader finds no page
  // content landmark (#5708, the agent contract).
  it("is the page's main landmark, holding the title and the form", () => {
    render(
      <AuthShell title="Sign in" subtitle="Use your admin account.">
        <form aria-label="Sign in form" />
      </AuthShell>,
    );
    const main = screen.getByRole("main");
    expect(
      within(main).getByRole("heading", { level: 1, name: "Sign in" }),
    ).toBeInTheDocument();
    expect(
      within(main).getByRole("form", { name: "Sign in form" }),
    ).toBeInTheDocument();
  });
});
