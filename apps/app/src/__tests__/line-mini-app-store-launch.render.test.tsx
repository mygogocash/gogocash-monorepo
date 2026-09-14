import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  lineMiniAppStoreLaunchAppStoreAction,
  lineMiniAppStoreLaunchBody,
  lineMiniAppStoreLaunchEmailAction,
  lineMiniAppStoreLaunchPhoneAction,
  lineMiniAppStoreLaunchPlaySoon,
  lineMiniAppStoreLaunchReadyTitle,
  lineMiniAppStoreLaunchTitle,
} from "@mobile/account/lineMiniAppStoreLaunch";
import { LineMiniAppStoreLaunchCard } from "@mobile/components/LineMiniAppStoreLaunchCard";

describe("LineMiniAppStoreLaunchCard", () => {
  it("LINE mini-app with a store identifier > then it shows the ready card and both store links", () => {
    render(
      createElement(LineMiniAppStoreLaunchCard, {
        hasEmailPassword: true,
        inLineMiniApp: true,
        phone: "+66812345678",
      }),
    );

    expect(screen.getByTestId("line-mini-app-store-launch")).toBeTruthy();
    expect(screen.getByText(lineMiniAppStoreLaunchReadyTitle)).toBeTruthy();
    expect(screen.queryByText(lineMiniAppStoreLaunchTitle)).toBeNull();
    expect(screen.queryByText(lineMiniAppStoreLaunchBody)).toBeNull();
    expect(
      screen.queryByRole("link", { name: lineMiniAppStoreLaunchPhoneAction }),
    ).toBeNull();
    expect(
      screen.queryByRole("link", { name: lineMiniAppStoreLaunchEmailAction }),
    ).toBeNull();
    expect(
      screen.getByRole("link", {
        name: lineMiniAppStoreLaunchAppStoreAction,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: lineMiniAppStoreLaunchPlaySoon }),
    ).toBeTruthy();
    expect(screen.getByTestId("line-mini-app-store-launch-close")).toBeTruthy();
  });

  it("LINE mini-app > when close button is pressed > then it hides the card", () => {
    let dismissed = false;
    render(
      createElement(LineMiniAppStoreLaunchCard, {
        hasEmailPassword: true,
        inLineMiniApp: true,
        onDismiss: () => {
          dismissed = true;
        },
        phone: "+66812345678",
      }),
    );

    expect(screen.getByTestId("line-mini-app-store-launch")).toBeTruthy();
    fireEvent.click(screen.getByTestId("line-mini-app-store-launch-close"));

    expect(dismissed).toBe(true);
    expect(screen.queryByTestId("line-mini-app-store-launch")).toBeNull();
  });

  it("LINE mini-app with dismissed=true > then it renders nothing", () => {
    render(
      createElement(LineMiniAppStoreLaunchCard, {
        dismissed: true,
        inLineMiniApp: true,
        phone: "+66812345678",
      }),
    );

    expect(screen.queryByTestId("line-mini-app-store-launch")).toBeNull();
  });

  it("outside LINE mini-app > then it renders nothing", () => {
    render(
      createElement(LineMiniAppStoreLaunchCard, {
        inLineMiniApp: false,
        phone: "",
      }),
    );

    expect(screen.queryByTestId("line-mini-app-store-launch")).toBeNull();
  });

  it("asChild CTAs > given the source > then they do not pass a style array to Slot", () => {
    const source = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../components/LineMiniAppStoreLaunchCard.tsx",
      ),
      "utf8",
    );
    expect(source).toContain('<Link asChild href="/profile/verify-phone">');
    expect(source).toContain('<Link asChild href="/profile/link-email">');
    expect(source).not.toMatch(/asChild[\s\S]*?style=\{\[/);
  });
});
