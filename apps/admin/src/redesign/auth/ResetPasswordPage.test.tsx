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

import ResetPasswordPage, {
  LINK_EXPIRED_OR_USED,
  PASSWORD_SAVED,
  PASSWORDS_DONT_MATCH,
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

  it("3A Reset password > new and confirm password, Save password off until filled", async () => {
    await act(async () => {
      render(<ResetPasswordPage />);
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Reset password" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^new password$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^confirm password$/i)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Save password" }),
    ).toBeDisabled();
  });

  it("3B Passwords don't match > helper under confirm", async () => {
    const user = userEvent.setup();
    await act(async () => {
      render(<ResetPasswordPage />);
    });
    await user.type(screen.getByLabelText(/^new password$/i), "password1");
    await user.type(screen.getByLabelText(/^confirm password$/i), "password2");
    await user.click(screen.getByRole("button", { name: "Save password" }));
    expect(screen.getByText(PASSWORDS_DONT_MATCH)).toBeInTheDocument();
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
