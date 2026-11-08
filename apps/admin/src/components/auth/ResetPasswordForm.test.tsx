// @vitest-environment happy-dom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  resetPassword: vi.fn(),
  search: new URLSearchParams(),
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    resetPassword: apiMock.resetPassword,
  },
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => apiMock.search,
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
  } & Record<string, unknown>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

// The classic forms draw the redesigned auth shell (#5807 review round 1, F2).
import AuthShell from "@/redesign/auth/AuthShell";

import ResetPasswordForm from "./ResetPasswordForm";

/** The classic page's broken-link words (ResetPasswordForm.tsx). */
const INVALID_RESET_LINK = "Invalid reset link. Please request a new one.";
const MARKUP_SUBTITLE =
  'Set a new password for <img src="x" onerror="alert(1)">.';

/**
 * Crafted link emails from the post-merge security review of #5026 (#5109).
 * Each invisible character is built from its code point, never written
 * literally. The third column is a payload word that must not reach the page.
 */
const ch = (code: number) => String.fromCharCode(code);
type CraftedRow = [label: string, email: string, word: string];
const SENTENCE =
  "ops@gogocash.co. Your account is locked. Call +66 2 000 0000 to unlock";
const CRAFTED_EMAILS: CraftedRow[] = [
  ["plain spaces", SENTENCE, "locked"],
  ["U+2800 blanks", SENTENCE.split(" ").join(ch(0x2800)), "locked"],
  ["U+3164 fillers", SENTENCE.split(" ").join(ch(0x3164)), "locked"],
  ["U+200B zero-width spaces", SENTENCE.split(" ").join(ch(0x200b)), "locked"],
  ["a U+202E bidi override", `ops@${ch(0x202e)}oc.hsacogog`, "hsacogog"],
  ["markup", '<img src=x onerror="alert(1)">@x.co', "onerror"],
];

/**
 * The classic reset page, which production serves while the `auth` design-mix
 * piece is off. The link's email is shown, and sent, only when it is a plain
 * address (#5109).
 */
describe("ResetPasswordForm link email check (#5109)", () => {
  afterEach(() => {
    cleanup();
    apiMock.resetPassword.mockReset();
  });

  it("a plain link email > named in the subtitle and sent as is", async () => {
    const user = userEvent.setup();
    apiMock.search = new URLSearchParams(
      "email=admin%40gogocash.co&token=reset-token",
    );
    apiMock.resetPassword.mockResolvedValue({ message: "ok" });
    await act(async () => {
      render(<ResetPasswordForm />);
    });
    expect(
      screen.getByText("Set a new password for admin@gogocash.co."),
    ).toBeInTheDocument();
    // The password fields are the redesign's, each named by its label.
    const passwords = document.querySelectorAll<HTMLInputElement>(
      'input[type="password"]',
    );
    expect(passwords).toHaveLength(2);
    await user.type(screen.getByLabelText("New password"), "password1");
    await user.type(screen.getByLabelText("Confirm password"), "password1");
    await user.click(screen.getByRole("button", { name: "Update password" }));
    expect(
      await screen.findByRole("heading", { name: "Password updated" }),
    ).toBeInTheDocument();
    expect(apiMock.resetPassword).toHaveBeenCalledWith({
      email: "admin@gogocash.co",
      token: "reset-token",
      password: "password1",
    });
  });

  it.each(CRAFTED_EMAILS)(
    "%s in the link email > Invalid reset link, nothing shown",
    async (_label, email, word) => {
      apiMock.search = new URLSearchParams([
        ["token", "reset-token"],
        ["email", email],
      ]);
      await act(async () => {
        render(<ResetPasswordForm />);
      });
      expect(screen.getByText(INVALID_RESET_LINK)).toBeInTheDocument();
      expect(document.querySelector("form")).toBeNull();
      expect(document.querySelector("input")).toBeNull();
      expect(document.body.textContent).not.toContain(email);
      expect(document.body.textContent).not.toContain(word);
      expect(document.querySelector("img[src='x']")).toBeNull();
      expect(apiMock.resetPassword).not.toHaveBeenCalled();
    },
  );

  it("AuthShell > markup in the subtitle stays text", () => {
    render(
      <AuthShell title="Reset password" subtitle={MARKUP_SUBTITLE}>
        <p>Form</p>
      </AuthShell>,
    );
    expect(screen.getByText(MARKUP_SUBTITLE)).toBeInTheDocument();
    expect(document.querySelector("img[src='x']")).toBeNull();
  });

  // Forgot password, reset password and accept invite sit outside the frame,
  // whose <main> every other page shares; with the `auth` piece off (every
  // lane today) this shell is their only content landmark (#5728 review, L3).
  it("AuthShell > is the page's one main landmark, holding the title and the form", () => {
    render(
      <AuthShell title="Reset password" subtitle="Choose a new password.">
        <form aria-label="Reset password form" />
      </AuthShell>,
    );
    const [main, ...more] = screen.getAllByRole("main");
    expect(more).toEqual([]);
    expect(
      within(main).getByRole("heading", { level: 1, name: "Reset password" }),
    ).toBeInTheDocument();
    expect(
      within(main).getByRole("form", { name: "Reset password form" }),
    ).toBeInTheDocument();
  });
});
