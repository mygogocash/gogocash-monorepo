// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  resetPassword: vi.fn(),
  search: new URLSearchParams("email=admin%40gogocash.co&token=reset-token"),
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

import { PASSWORDS_DONT_MATCH, TYPE_PASSWORD_AGAIN } from "./passwordPair";
import ResetPasswordPage, {
  LINK_EXPIRED_OR_USED,
  PASSWORD_SAVED,
} from "./ResetPasswordPage";

describe("ResetPasswordPage board states", () => {
  beforeEach(() => {
    apiMock.search = new URLSearchParams(
      "email=admin%40gogocash.co&token=reset-token",
    );
  });

  afterEach(() => {
    cleanup();
    apiMock.resetPassword.mockReset();
  });

  it("3A Reset password > new and confirm password, and Save password on from the start (#5705 P2-18, review r1 L3)", async () => {
    await act(async () => {
      render(<ResetPasswordPage />);
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Reset password" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^new password$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^confirm password$/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save password" })).toBeEnabled();
    expect(document.querySelector("[aria-invalid='true']")).toBeNull();
  });

  it("3B Passwords don't match > helper under confirm, which takes focus, and no request goes out", async () => {
    const user = userEvent.setup();
    await act(async () => {
      render(<ResetPasswordPage />);
    });
    await user.type(screen.getByLabelText(/^new password$/i), "password1");
    await user.type(screen.getByLabelText(/^confirm password$/i), "password2");
    await user.click(screen.getByRole("button", { name: "Save password" }));
    expect(screen.getByText(PASSWORDS_DONT_MATCH)).toBeInTheDocument();
    const confirm = screen.getByLabelText(/^confirm password$/i);
    expect(confirm).toHaveAttribute("aria-invalid", "true");
    expect(document.activeElement).toBe(confirm);
    expect(apiMock.resetPassword).not.toHaveBeenCalled();
  });

  it("an empty form submitted > no request goes out, New password says it needs 8 characters and takes focus, and typing 8 clears it (review r1 L3)", async () => {
    const user = userEvent.setup();
    await act(async () => {
      render(<ResetPasswordPage />);
    });
    const password = screen.getByLabelText(/^new password$/i);
    await user.click(screen.getByRole("button", { name: "Save password" }));

    expect(apiMock.resetPassword).not.toHaveBeenCalled();
    expect(password).toHaveAttribute("aria-invalid", "true");
    expect(password).toHaveAccessibleDescription("At least 8 characters.");
    expect(screen.getByText("At least 8 characters.").className).toContain(
      "text-ggc-danger",
    );
    expect(document.activeElement).toBe(password);
    expect(screen.getByRole("button", { name: "Save password" })).toBeEnabled();

    await user.type(password, "1234567");
    await user.click(screen.getByRole("button", { name: "Save password" }));
    expect(apiMock.resetPassword).not.toHaveBeenCalled();
    expect(password).toHaveAttribute("aria-invalid", "true");

    await user.type(password, "8");
    expect(password).not.toHaveAttribute("aria-invalid");
  });

  it("a long enough password and an empty confirm > confirm asks for the password again and takes focus (review r1 L3)", async () => {
    const user = userEvent.setup();
    await act(async () => {
      render(<ResetPasswordPage />);
    });
    await user.type(screen.getByLabelText(/^new password$/i), "password1");
    await user.click(screen.getByRole("button", { name: "Save password" }));

    const confirm = screen.getByLabelText(/^confirm password$/i);
    expect(apiMock.resetPassword).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/^new password$/i)).not.toHaveAttribute(
      "aria-invalid",
    );
    expect(confirm).toHaveAttribute("aria-invalid", "true");
    expect(confirm).toHaveAccessibleDescription(TYPE_PASSWORD_AGAIN);
    expect(document.activeElement).toBe(confirm);
    await user.type(confirm, "p");
    expect(confirm).not.toHaveAttribute("aria-invalid");
  });

  it("a password manager fills both boxes without an input event > Save password still saves those values (review r1 L3)", async () => {
    const user = userEvent.setup();
    apiMock.resetPassword.mockResolvedValue({});
    await act(async () => {
      render(<ResetPasswordPage />);
    });
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    setter?.call(screen.getByLabelText(/^new password$/i), "from-manager-1");
    setter?.call(
      screen.getByLabelText(/^confirm password$/i),
      "from-manager-1",
    );

    await user.click(screen.getByRole("button", { name: "Save password" }));

    expect(apiMock.resetPassword).toHaveBeenCalledWith({
      email: "admin@gogocash.co",
      token: "reset-token",
      password: "from-manager-1",
    });
    expect(
      await screen.findByRole("heading", { level: 1, name: PASSWORD_SAVED }),
    ).toBeInTheDocument();
  });

  it("3C Link expired or used > when the token is missing or the server refuses", async () => {
    apiMock.search = new URLSearchParams();
    await act(async () => {
      render(<ResetPasswordPage />);
    });
    expect(screen.getByRole("alert")).toHaveTextContent(LINK_EXPIRED_OR_USED);
    expect(
      screen.getByRole("link", { name: /request a new reset link/i }),
    ).toHaveAttribute("href", "/forgot-password");
  });

  it("3C Link expired or used > after a refused reset", async () => {
    const user = userEvent.setup();
    apiMock.resetPassword.mockRejectedValue(new Error("gone"));
    await act(async () => {
      render(<ResetPasswordPage />);
    });
    await user.type(screen.getByLabelText(/^new password$/i), "password1");
    await user.type(screen.getByLabelText(/^confirm password$/i), "password1");
    await user.click(screen.getByRole("button", { name: "Save password" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      LINK_EXPIRED_OR_USED,
    );
  });

  it("3D Password saved > success and go to sign in", async () => {
    const user = userEvent.setup();
    apiMock.resetPassword.mockResolvedValue({});
    await act(async () => {
      render(<ResetPasswordPage />);
    });
    await user.type(screen.getByLabelText(/^new password$/i), "password1");
    await user.type(screen.getByLabelText(/^confirm password$/i), "password1");
    await user.click(screen.getByRole("button", { name: "Save password" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: PASSWORD_SAVED }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /go to sign in/i }),
    ).toHaveAttribute("href", "/signin");
  });
});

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

/** The error apiClient throws for a 400 (lib/api.ts), not a raw axios one. */
function apiRefusal(message: string) {
  return Object.assign(new Error(message), { status: 400 });
}

describe("ResetPasswordPage link email check (#5109)", () => {
  afterEach(() => {
    cleanup();
    apiMock.resetPassword.mockReset();
  });

  it.each(CRAFTED_EMAILS)(
    "3C %s in the link email > Link expired or used, nothing shown",
    async (_label, email, word) => {
      apiMock.search = new URLSearchParams([
        ["token", "reset-token"],
        ["email", email],
      ]);
      await act(async () => {
        render(<ResetPasswordPage />);
      });
      expect(screen.getByRole("alert")).toHaveTextContent(LINK_EXPIRED_OR_USED);
      expect(document.querySelector("form")).toBeNull();
      expect(document.querySelector("input")).toBeNull();
      expect(document.body.textContent).not.toContain(email);
      expect(document.body.textContent).not.toContain(word);
      expect(document.querySelector("img[src='x']")).toBeNull();
      expect(apiMock.resetPassword).not.toHaveBeenCalled();
    },
  );

  it("3A a plain link email > named in the subtitle and sent as is", async () => {
    const user = userEvent.setup();
    apiMock.search = new URLSearchParams(
      "email=admin%40gogocash.co&token=reset-token",
    );
    apiMock.resetPassword.mockResolvedValue({ message: "ok" });
    await act(async () => {
      render(<ResetPasswordPage />);
    });
    expect(
      screen.getByText("Set a new password for admin@gogocash.co."),
    ).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^new password$/i), "password1");
    await user.type(screen.getByLabelText(/^confirm password$/i), "password1");
    await user.click(screen.getByRole("button", { name: "Save password" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: PASSWORD_SAVED }),
    ).toBeInTheDocument();
    expect(apiMock.resetPassword).toHaveBeenCalledWith({
      email: "admin@gogocash.co",
      token: "reset-token",
      password: "password1",
    });
  });

  it("3C a refused reset > the form gives way to Request a new reset link", async () => {
    const user = userEvent.setup();
    apiMock.search = new URLSearchParams(
      "email=admin%40gogocash.co&token=reset-token",
    );
    apiMock.resetPassword.mockRejectedValue(
      apiRefusal("Invalid or expired reset link"),
    );
    await act(async () => {
      render(<ResetPasswordPage />);
    });
    await user.type(screen.getByLabelText(/^new password$/i), "password1");
    await user.type(screen.getByLabelText(/^confirm password$/i), "password1");
    await user.click(screen.getByRole("button", { name: "Save password" }));
    expect(
      await screen.findByRole("link", { name: /request a new reset link/i }),
    ).toHaveAttribute("href", "/forgot-password");
    expect(screen.queryByRole("button", { name: "Save password" })).toBeNull();
  });
});
