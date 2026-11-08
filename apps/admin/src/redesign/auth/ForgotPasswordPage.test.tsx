// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  requestPasswordReset: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    requestPasswordReset: apiMock.requestPasswordReset,
  },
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

import ForgotPasswordPage, { RESET_LINK_SENT } from "./ForgotPasswordPage";

describe("ForgotPasswordPage board states", () => {
  afterEach(() => {
    cleanup();
    apiMock.requestPasswordReset.mockReset();
  });

  it("2A Forgot password > email, and Send reset link on from the start (#5705 P2-18, review r1 L3)", async () => {
    await act(async () => {
      render(<ForgotPasswordPage />);
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Forgot password" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^email$/i)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Send reset link" }),
    ).toBeEnabled();
    expect(document.querySelector("[aria-invalid='true']")).toBeNull();
    expect(
      screen.getByRole("link", { name: /back to sign in/i }),
    ).toHaveAttribute("href", "/signin");
  });

  it("an empty or spaces-only email submitted > no request goes out, the email says what to type and takes focus, and typing clears the words (review r1 L3)", async () => {
    const user = userEvent.setup();
    await act(async () => {
      render(<ForgotPasswordPage />);
    });
    const email = screen.getByLabelText(/^email$/i);
    await user.click(screen.getByRole("button", { name: "Send reset link" }));

    expect(apiMock.requestPasswordReset).not.toHaveBeenCalled();
    expect(email).toHaveAttribute("aria-invalid", "true");
    expect(email).toHaveAccessibleDescription("Type your email.");
    expect(document.activeElement).toBe(email);
    expect(
      screen.getByRole("button", { name: "Send reset link" }),
    ).toBeEnabled();

    await user.type(email, "   ");
    await user.click(screen.getByRole("button", { name: "Send reset link" }));
    expect(apiMock.requestPasswordReset).not.toHaveBeenCalled();
    expect(email).toHaveAttribute("aria-invalid", "true");

    await user.type(email, "a");
    expect(email).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByText("Type your email.")).toBeNull();
  });

  it("a password manager fills the email without an input event > Send reset link still sends it (review r1 L3)", async () => {
    const user = userEvent.setup();
    apiMock.requestPasswordReset.mockResolvedValue({
      message: RESET_LINK_SENT,
    });
    await act(async () => {
      render(<ForgotPasswordPage />);
    });
    const email = screen.getByLabelText(/^email$/i);
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(email, "admin@gogocash.co");

    await user.click(screen.getByRole("button", { name: "Send reset link" }));

    expect(apiMock.requestPasswordReset).toHaveBeenCalledWith(
      "admin@gogocash.co",
    );
    expect(await screen.findByText(RESET_LINK_SENT)).toBeInTheDocument();
  });

  it("2B Reset link sent > confirmation and back to sign in", async () => {
    const user = userEvent.setup();
    apiMock.requestPasswordReset.mockResolvedValue({
      message: RESET_LINK_SENT,
    });
    await act(async () => {
      render(<ForgotPasswordPage />);
    });

    await user.type(screen.getByLabelText(/^email$/i), "admin@gogocash.co");
    await user.click(screen.getByRole("button", { name: "Send reset link" }));

    expect(await screen.findByRole("status")).toHaveTextContent(
      RESET_LINK_SENT,
    );
    expect(
      screen.getByRole("link", { name: /back to sign in/i }),
    ).toHaveAttribute("href", "/signin");
  });
});
