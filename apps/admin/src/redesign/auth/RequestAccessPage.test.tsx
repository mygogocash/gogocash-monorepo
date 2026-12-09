// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import RequestAccessPage from "./RequestAccessPage";

describe("RequestAccessPage", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows open-admin action when the Google account is already whitelisted", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          email: "fronk.kunanon@gogocash.co",
          whitelisted: true,
          request: null,
        }),
        { status: 200 },
      ),
    );

    render(<RequestAccessPage />);
    await waitFor(() =>
      expect(
        screen.getByRole("link", { name: "Open GoGoCash Admin" }),
      ).toHaveAttribute("href", "/api/auth/access-sso"),
    );
  });

  it("lets a non-whitelisted Google user submit their purpose", async () => {
    const user = userEvent.setup();
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            email: "new.teammate@gogocash.co",
            whitelisted: false,
            request: null,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "req-1",
            email: "new.teammate@gogocash.co",
            displayName: "Somchai",
            purpose: "Manage Thailand merchant offers and review rejections.",
            requestedRole: "editor",
            requestedMarkets: [],
            status: "pending",
            reviewNote: null,
            reviewedAt: null,
            createdAt: "2026-12-09T07:00:00.000Z",
            updatedAt: "2026-12-09T07:00:00.000Z",
          }),
          { status: 201 },
        ),
      );

    render(<RequestAccessPage />);

    await waitFor(() =>
      expect(screen.getByText("new.teammate@gogocash.co")).toBeInTheDocument(),
    );

    await user.type(screen.getByLabelText(/your name/i), "Somchai");
    await user.selectOptions(
      screen.getByLabelText(/requested role/i),
      "editor",
    );
    await user.type(
      screen.getByLabelText(/why do you need access/i),
      "Manage Thailand merchant offers and review rejections.",
    );
    await user.click(
      screen.getByRole("button", { name: "Submit access request" }),
    );

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        /Request submitted for Super Admin review/i,
      ),
    );
    expect(document.activeElement).not.toBe(document.body);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(
      screen.getByRole("link", { name: "Switch Google account" }),
    ).toHaveAttribute("href", "/cdn-cgi/access/logout");
  });

  it("handles uncertain 5xx/network outcomes without saying unsaved, locks submit until status re-read, and keeps focus visible", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            email: "new.teammate@gogocash.co",
            whitelisted: false,
            request: null,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "Gateway error" }), {
          status: 502,
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            email: "new.teammate@gogocash.co",
            whitelisted: false,
            request: {
              id: "req-saved",
              email: "new.teammate@gogocash.co",
              displayName: null,
              purpose: "Manage Thailand merchant offers and review rejections.",
              requestedRole: "viewer",
              requestedMarkets: [],
              status: "pending",
              reviewNote: null,
              reviewedAt: null,
              createdAt: "2026-12-09T07:00:00.000Z",
              updatedAt: "2026-12-09T07:00:00.000Z",
            },
          }),
          { status: 200 },
        ),
      );

    render(<RequestAccessPage />);
    await waitFor(() =>
      expect(screen.getByText("new.teammate@gogocash.co")).toBeInTheDocument(),
    );

    await user.type(
      screen.getByLabelText(/why do you need access/i),
      "Manage Thailand merchant offers and review rejections.",
    );
    await user.click(
      screen.getByRole("button", { name: "Submit access request" }),
    );

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        /may have been saved/i,
      ),
    );
    expect(document.activeElement).not.toBe(document.body);
    expect(
      screen.getByRole("button", { name: "Submit access request" }),
    ).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Check status" }));
    await waitFor(() =>
      expect(screen.getByText("Pending review")).toBeInTheDocument(),
    );
    expect(
      screen.getByRole("button", { name: "Update request" }),
    ).toBeEnabled();
  });
});
