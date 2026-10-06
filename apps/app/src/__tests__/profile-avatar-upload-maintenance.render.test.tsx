import { createElement, type ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@mobile/api/client";
import { toastErrorMessages } from "@mobile/i18n/toastMessages";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const uploadMocks = vi.hoisted(() => ({
  uploadProfileAvatarForActiveSession: vi.fn(),
  updateCachedProfileAvatarForIdentity: vi.fn(),
}));

vi.mock("@mobile/account/profileAvatarUpload", () => ({
  uploadProfileAvatarForActiveSession:
    uploadMocks.uploadProfileAvatarForActiveSession,
  updateCachedProfileAvatarForIdentity:
    uploadMocks.updateCachedProfileAvatarForIdentity,
}));

const toastShow = vi.hoisted(() => vi.fn());
vi.mock("@mobile/hooks/useToast", () => ({
  useToast: () => ({ show: toastShow }),
}));

import { useProfileAvatarUpload } from "@mobile/hooks/useProfileAvatarUpload";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

function AvatarUploadProbe() {
  const { pickAndUpload, uploading } = useProfileAvatarUpload();
  return createElement(
    "button",
    {
      onClick: () => {
        void pickAndUpload();
      },
      type: "button",
    },
    uploading ? "Uploading…" : "Change photo",
  );
}

function withProviders(node: ReactElement): ReactElement {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return createElement(
    QueryClientProvider,
    { client: queryClient },
    createElement(
      ThemeProvider,
      {},
      createElement(LocaleProvider, {}, node),
    ),
  );
}

const imageFile = new File(["avatar"], "avatar.png", { type: "image/png" });

function stubFilePicker() {
  const realCreateElement = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation((tagName, options) => {
    const element = realCreateElement(tagName, options);
    if (tagName.toLowerCase() !== "input") {
      return element;
    }
    Object.defineProperty(element, "files", {
      configurable: true,
      get: () => [imageFile],
    });
    element.click = () => {
      element.onchange?.(new Event("change"));
    };
    return element;
  });
}

describe("profile avatar upload maintenance (#3041)", () => {
  beforeEach(() => {
    toastShow.mockReset();
    uploadMocks.uploadProfileAvatarForActiveSession.mockReset();
    uploadMocks.updateCachedProfileAvatarForIdentity.mockReset();
    stubFilePicker();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("given a maintenance refusal > then the toast is the short-break copy, not the generic upload failure", async () => {
    uploadMocks.uploadProfileAvatarForActiveSession.mockRejectedValue(
      new ApiError("Service is under maintenance.", 503, "MAINTENANCE", 120),
    );

    render(withProviders(createElement(AvatarUploadProbe)));
    fireEvent.click(screen.getByRole("button", { name: "Change photo" }));

    await waitFor(() => {
      expect(toastShow).toHaveBeenCalledWith(toastErrorMessages.maintenance);
    });
    expect(toastShow).not.toHaveBeenCalledWith(
      toastErrorMessages.uploadPhotoFailed,
    );
    expect(
      uploadMocks.updateCachedProfileAvatarForIdentity,
    ).not.toHaveBeenCalled();
  });

  it("given a generic server failure > then the toast still names the photo upload", async () => {
    uploadMocks.uploadProfileAvatarForActiveSession.mockRejectedValue(
      new ApiError("Internal Server Error", 500, "INTERNAL"),
    );

    render(withProviders(createElement(AvatarUploadProbe)));
    fireEvent.click(screen.getByRole("button", { name: "Change photo" }));

    await waitFor(() => {
      expect(toastShow).toHaveBeenCalledWith(
        toastErrorMessages.uploadPhotoFailed,
      );
    });
    expect(toastShow).not.toHaveBeenCalledWith(toastErrorMessages.maintenance);
  });
});
