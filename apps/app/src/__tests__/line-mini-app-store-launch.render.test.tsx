import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { render, screen } from "@testing-library/react";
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
  it("LINE mini-app > then it renders nothing", () => {
    render(
      createElement(LineMiniAppStoreLaunchCard, {
        hasEmailPassword: true,
        inLineMiniApp: true,
        phone: "+66812345678",
      }),
    );

    expect(screen.queryByTestId("line-mini-app-store-launch")).toBeNull();
    expect(screen.queryByText(lineMiniAppStoreLaunchTitle)).toBeNull();
    expect(screen.queryByText(lineMiniAppStoreLaunchReadyTitle)).toBeNull();
    expect(screen.queryByText(lineMiniAppStoreLaunchBody)).toBeNull();
    expect(
      screen.queryByRole("link", { name: lineMiniAppStoreLaunchPhoneAction }),
    ).toBeNull();
    expect(
      screen.queryByRole("link", { name: lineMiniAppStoreLaunchEmailAction }),
    ).toBeNull();
    expect(
      screen.queryByRole("link", {
        name: lineMiniAppStoreLaunchAppStoreAction,
      }),
    ).toBeNull();
    expect(screen.queryByText(lineMiniAppStoreLaunchPlaySoon)).toBeNull();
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
