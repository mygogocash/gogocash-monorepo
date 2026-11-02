// @vitest-environment happy-dom
/**
 * Page 83, board 2D · Signed out after a password change (#4335).
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import PasswordChangedNotice, {
  PASSWORD_CHANGED_HREF,
  PASSWORD_CHANGED_MESSAGE,
} from "./PasswordChangedNotice";

afterEach(() => cleanup());

describe("2D · Signed out after a password change (page 83, #4335)", () => {
  it("shows the green line the sign-in page opens with after a password change", () => {
    render(<PasswordChangedNotice />);

    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent(PASSWORD_CHANGED_MESSAGE);
    expect(PASSWORD_CHANGED_HREF).toBe("/signin?passwordChanged=1");
  });
});
