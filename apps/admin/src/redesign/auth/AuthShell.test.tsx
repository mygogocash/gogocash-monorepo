// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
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
});
