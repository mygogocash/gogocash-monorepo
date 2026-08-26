import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  lineMiniAppSetupAction,
  lineMiniAppSetupBody,
  lineMiniAppSetupTitle,
} from "@mobile/account/lineAppSignInCompleteness";
import { LineMiniAppSignInSetupCard } from "@mobile/components/LineMiniAppSignInSetupCard";

describe("LineMiniAppSignInSetupCard", () => {
  it("LINE mini-app with no email or phone > then it offers Link Phone Number", () => {
    render(
      createElement(LineMiniAppSignInSetupCard, {
        inLineMiniApp: true,
        phone: "",
      }),
    );

    expect(screen.getByTestId("line-mini-app-sign-in-setup")).toBeTruthy();
    expect(screen.getByText(lineMiniAppSetupTitle)).toBeTruthy();
    expect(screen.getByText(lineMiniAppSetupBody)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: lineMiniAppSetupAction }).getAttribute("href"),
    ).toBe("/profile/verify-phone");
  });

  it("LINE mini-app with a phone already linked > then it renders nothing", () => {
    render(
      createElement(LineMiniAppSignInSetupCard, {
        inLineMiniApp: true,
        phone: "+66812345678",
      }),
    );

    expect(screen.queryByTestId("line-mini-app-sign-in-setup")).toBeNull();
  });

  it("outside LINE mini-app > then it renders nothing", () => {
    render(
      createElement(LineMiniAppSignInSetupCard, {
        inLineMiniApp: false,
        phone: "",
      }),
    );

    expect(screen.queryByTestId("line-mini-app-sign-in-setup")).toBeNull();
  });

  it("asChild CTA > given the source > then it does not pass a style array to Slot", () => {
    const source = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../components/LineMiniAppSignInSetupCard.tsx",
      ),
      "utf8",
    );
    expect(source).toContain("<Link asChild href=\"/profile/verify-phone\">");
    expect(source).not.toMatch(/asChild[\s\S]*?style=\{\[/);
  });
});
