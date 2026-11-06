import { beforeEach, describe, expect, it, vi } from "vitest";

import client from "@/lib/axios/client";
import {
  ADMIN_APP_OPEN_POPUPS_PATH,
  ADMIN_APP_OPEN_POPUP_MEDIA_PATH,
  APP_OPEN_POPUP_MEDIA_FIELD,
  fetchAdminAppOpenPopups,
  saveAdminAppOpenPopups,
  uploadAppOpenPopupMedia,
} from "@/lib/appOpenPopupApi";
import type { AppOpenPopup, AppOpenPopupInput } from "@gogocash/contracts";

vi.mock("@/lib/axios/client", () => ({
  default: { get: vi.fn(), put: vi.fn(), post: vi.fn() },
}));

const getMock = vi.mocked(client.get);
const putMock = vi.mocked(client.put);
const postMock = vi.mocked(client.post);

function popup(patch: Partial<AppOpenPopup> = {}): AppOpenPopup {
  return {
    id: "p1",
    order: 1,
    imageDesktop: "https://cdn.example.com/desktop.png",
    imageMobile: "",
    link: "",
    duration: "5",
    startDate: "",
    endForever: true,
    endDate: "",
    enabled: true,
    platforms: ["web", "ios", "android"],
    ...patch,
  };
}

function input(patch: Partial<AppOpenPopupInput> = {}): AppOpenPopupInput {
  return {
    imageDesktop: "",
    imageMobile: "",
    link: "",
    duration: "5",
    startDate: "",
    endForever: true,
    endDate: "",
    enabled: true,
    platforms: ["web", "ios", "android"],
    ...patch,
  };
}

beforeEach(() => {
  getMock.mockReset();
  putMock.mockReset();
  postMock.mockReset();
});

describe("fetchAdminAppOpenPopups > given the admin set endpoint > then returns the server popups", () => {
  it("GETs the guarded admin path and unwraps `popups`", async () => {
    getMock.mockResolvedValue({ data: { popups: [popup()] } });

    const result = await fetchAdminAppOpenPopups();

    expect(getMock).toHaveBeenCalledWith(ADMIN_APP_OPEN_POPUPS_PATH);
    getMock.mockResolvedValue({ data: { popups: [] } });
    await fetchAdminAppOpenPopups("VN");
    expect(getMock).toHaveBeenCalledWith(
      `${ADMIN_APP_OPEN_POPUPS_PATH}?market=VN`,
    );
    expect(ADMIN_APP_OPEN_POPUPS_PATH).toBe("/admin/app-open-popups");
    expect(result).toEqual([popup()]);
  });

  it("given a body without a popups array > then yields an empty set rather than throwing", async () => {
    getMock.mockResolvedValue({ data: {} });

    await expect(fetchAdminAppOpenPopups()).resolves.toEqual([]);
  });
});

describe("saveAdminAppOpenPopups > given an edited set > then replaces the server set", () => {
  it("PUTs { popups } and returns the server-confirmed set", async () => {
    const saved = popup({ id: "srv-1", order: 1 });
    putMock.mockResolvedValue({ data: { popups: [saved] } });

    const result = await saveAdminAppOpenPopups([
      input({ link: "https://a.co" }),
    ]);

    expect(putMock).toHaveBeenCalledWith(ADMIN_APP_OPEN_POPUPS_PATH, {
      popups: [input({ link: "https://a.co" })],
    });
    expect(result).toEqual([saved]);
  });

  it("given the server rejects the set > then the rejection propagates to the caller", async () => {
    putMock.mockRejectedValue({
      data: { message: "endDate must not precede startDate" },
    });

    await expect(saveAdminAppOpenPopups([input()])).rejects.toMatchObject({
      data: { message: "endDate must not precede startDate" },
    });
  });
});

describe("uploadAppOpenPopupMedia > given a picked file > then returns the stored public URL", () => {
  it("POSTs multipart under the `file` field and returns `url`", async () => {
    postMock.mockResolvedValue({
      data: { url: "https://cdn.example.com/popup/hero.png" },
    });
    const file = new File(["art"], "hero.png", { type: "image/png" });

    const url = await uploadAppOpenPopupMedia(file);

    expect(url).toBe("https://cdn.example.com/popup/hero.png");
    expect(APP_OPEN_POPUP_MEDIA_FIELD).toBe("file");
    expect(ADMIN_APP_OPEN_POPUP_MEDIA_PATH).toBe(
      "/admin/app-open-popups/media",
    );

    const [path, body, config] = postMock.mock.calls[0] ?? [];
    expect(path).toBe(ADMIN_APP_OPEN_POPUP_MEDIA_PATH);
    expect(body).toBeInstanceOf(FormData);
    expect((body as FormData).get("file")).toBe(file);
    expect(config?.timeout).toBe(120_000);
  });

  it("given the server answers 200 with no url > then throws instead of reporting success", async () => {
    postMock.mockResolvedValue({ data: { url: "" } });
    const file = new File(["art"], "hero.png", { type: "image/png" });

    await expect(uploadAppOpenPopupMedia(file)).rejects.toThrow(/image url/i);
  });
});
