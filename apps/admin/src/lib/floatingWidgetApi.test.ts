import { beforeEach, describe, expect, it, vi } from "vitest";

import client from "@/lib/axios/client";
import {
  ADMIN_FLOATING_WIDGET_MEDIA_PATH,
  ADMIN_FLOATING_WIDGET_PATH,
  FLOATING_WIDGET_MEDIA_FIELD,
  adminFloatingWidgetPath,
  describeFloatingWidgetSetProblem,
  fetchAdminFloatingWidgets,
  floatingWidgetMediaProblem,
  saveAdminFloatingWidgets,
  uploadFloatingWidgetMedia,
} from "@/lib/floatingWidgetApi";
import {
  FLOATING_WIDGET_ANIMATED_MAX_BYTES,
  type FloatingWidgetAdmin,
  type FloatingWidgetInput,
  type FloatingWidgetAppearance,
} from "@gogocash/contracts";
import {
  floatingWidgetToFormItem,
  floatingWidgetFormItemToInput,
} from "@/components/floating-widget/floatingWidgetForm";

vi.mock("@/lib/axios/client", () => ({
  default: { get: vi.fn(), put: vi.fn(), post: vi.fn() },
}));

const getMock = vi.mocked(client.get);
const putMock = vi.mocked(client.put);
const postMock = vi.mocked(client.post);

function input(patch: Partial<FloatingWidgetInput> = {}): FloatingWidgetInput {
  return {
    enabled: true,
    priority: 10,
    label: "Daily rewards",
    imageStaticUrl: "https://media.gogocash.co/floating-widget/bubble.png",
    imageAnimatedUrl: null,
    motion: "bob",
    link: { kind: "app", destination: "quest" },
    startsAt: "2026-10-01T09:00:00+07:00",
    endsAt: "2026-10-08T09:00:00+07:00",
    ...patch,
  };
}

function saved(patch: Partial<FloatingWidgetAdmin> = {}): FloatingWidgetAdmin {
  return { ...input(), widgetId: "fw_1", ...patch };
}

function fileOf(bytes: number, type: string, name = "bubble"): File {
  return new File([new Uint8Array(bytes)], name, { type });
}

beforeEach(() => {
  getMock.mockReset();
  putMock.mockReset();
  postMock.mockReset();
});

describe("adminFloatingWidgetPath > given a market > then builds the per-market admin path", () => {
  it("puts the ISO-2 market in the path, upper-cased", () => {
    expect(ADMIN_FLOATING_WIDGET_PATH).toBe("/admin/floating-widget");
    expect(adminFloatingWidgetPath("TH")).toBe("/admin/floating-widget/TH");
    expect(adminFloatingWidgetPath("vn")).toBe("/admin/floating-widget/VN");
  });

  it("given a value that is not an ISO-2 market > then throws instead of calling the API with it", () => {
    expect(() => adminFloatingWidgetPath("")).toThrow(/market/i);
    expect(() => adminFloatingWidgetPath("THA")).toThrow(/market/i);
    expect(() => adminFloatingWidgetPath("../x")).toThrow(/market/i);
  });
});

describe("fetchAdminFloatingWidgets > given the admin set endpoint > then returns the market's whole set", () => {
  it("GETs /admin/floating-widget/:market and unwraps `widgets`", async () => {
    getMock.mockResolvedValue({ data: { market: "VN", widgets: [saved()] } });

    const result = await fetchAdminFloatingWidgets("VN");

    expect(getMock).toHaveBeenCalledWith("/admin/floating-widget/VN");
    expect(result).toEqual([saved()]);
  });

  it("given a body without a widgets array > then throws rather than hydrating an empty set a save would wipe", async () => {
    getMock.mockResolvedValue({ data: {} });

    await expect(fetchAdminFloatingWidgets("TH")).rejects.toThrow(
      /unexpected/i,
    );
  });

  it("given a widget without a string widgetId > then throws", async () => {
    getMock.mockResolvedValue({
      data: { market: "TH", widgets: [{ ...saved(), widgetId: 7 }] },
    });

    await expect(fetchAdminFloatingWidgets("TH")).rejects.toThrow(
      /unexpected/i,
    );
  });
});

describe("saveAdminFloatingWidgets > given an edited set > then replaces the market's server set", () => {
  it("explains invalid appearance without sending a request", async () => {
    const appearance = {
      size: 100,
      shape: "circle",
      corner: "bottom-right",
    } as unknown as FloatingWidgetAppearance;
    await expect(
      saveAdminFloatingWidgets("TH", [input({ appearance })]),
    ).rejects.toThrow(/Widget 1:.*48.*64.*80/);
    expect(putMock).not.toHaveBeenCalled();
  });

  it.each<FloatingWidgetAppearance | null | undefined>([
    { size: 80, shape: "artwork", corner: "top-left" },
    null,
    undefined,
  ])(
    "keeps appearance %j and identity through edit, save and reload",
    async (appearance) => {
      let stored = saved(appearance === undefined ? {} : { appearance });
      getMock.mockImplementation(async () => ({
        data: { market: "TH", widgets: [stored] },
      }));
      putMock.mockImplementation(async (_url, body) => {
        stored = (body as { widgets: FloatingWidgetAdmin[] }).widgets[0];
        return { data: { market: "TH", widgets: [stored] } };
      });
      const [loaded] = await fetchAdminFloatingWidgets("TH");
      const draft = floatingWidgetToFormItem(loaded, "Asia/Bangkok");
      const body = floatingWidgetFormItemToInput(
        { ...draft, label: "Updated" },
        "Asia/Bangkok",
      );
      const [confirmed] = await saveAdminFloatingWidgets("TH", [body]);
      const [reloaded] = await fetchAdminFloatingWidgets("TH");
      expect(body.appearance).toEqual(appearance);
      expect(confirmed.appearance).toEqual(appearance);
      expect(reloaded).toMatchObject({ widgetId: "fw_1", label: "Updated" });
      expect(reloaded.appearance).toEqual(appearance);
      if (appearance === undefined)
        expect(body).not.toHaveProperty("appearance");
    },
  );

  it("PUTs { widgets } to the market path and returns the server-confirmed set", async () => {
    putMock.mockResolvedValue({
      data: { market: "TH", widgets: [saved({ widgetId: "srv-1" })] },
    });

    const result = await saveAdminFloatingWidgets("TH", [input()]);

    expect(putMock).toHaveBeenCalledWith("/admin/floating-widget/TH", {
      widgets: [input()],
    });
    expect(result).toEqual([saved({ widgetId: "srv-1" })]);
  });

  it("given an empty set > then sends [] so the market is cleared", async () => {
    putMock.mockResolvedValue({ data: { market: "TH", widgets: [] } });

    await expect(saveAdminFloatingWidgets("TH", [])).resolves.toEqual([]);
    expect(putMock).toHaveBeenCalledWith("/admin/floating-widget/TH", {
      widgets: [],
    });
  });

  it("given more than 3 widgets > then refuses before any request is sent", async () => {
    await expect(
      saveAdminFloatingWidgets("TH", [input(), input(), input(), input()]),
    ).rejects.toThrow(/at most 3/i);
    expect(putMock).not.toHaveBeenCalled();
  });

  it("given an app destination the app cannot route > then refuses before any request is sent", async () => {
    await expect(
      saveAdminFloatingWidgets("TH", [
        input(),
        input({ link: { kind: "app", destination: "shop:" } }),
      ]),
    ).rejects.toThrow(/widget 2.*destination/i);
    expect(putMock).not.toHaveBeenCalled();
  });

  it("given an external link that is not https > then refuses before any request is sent", async () => {
    await expect(
      saveAdminFloatingWidgets("TH", [
        input({ link: { kind: "external", url: "http://promo.example.com" } }),
      ]),
    ).rejects.toThrow(/widget 1.*https/i);
    await expect(
      saveAdminFloatingWidgets("TH", [
        input({ link: { kind: "external", url: "javascript:alert(1)" } }),
      ]),
    ).rejects.toThrow(/widget 1/i);
    expect(putMock).not.toHaveBeenCalled();
  });

  it("given the server rejects the set > then the rejection propagates for the caller to show verbatim", async () => {
    putMock.mockRejectedValue({
      data: { message: "imageStaticUrl must be on the media host" },
    });

    await expect(saveAdminFloatingWidgets("TH", [input()])).rejects.toEqual({
      data: { message: "imageStaticUrl must be on the media host" },
    });
  });
});

describe("describeFloatingWidgetSetProblem > given a set validation result > then names the widget and the fix", () => {
  it("returns null for a valid set", () => {
    expect(describeFloatingWidgetSetProblem({ ok: true })).toBeNull();
  });

  it("numbers the offending widget from 1", () => {
    expect(
      describeFloatingWidgetSetProblem({
        ok: false,
        reason: "invalid_window",
        index: 2,
      }),
    ).toMatch(/^Widget 3: /);
  });

  it("explains the cap for too_many", () => {
    expect(
      describeFloatingWidgetSetProblem({ ok: false, reason: "too_many" }),
    ).toMatch(/at most 3/i);
  });
});

describe("floatingWidgetMediaProblem > given a picked file > then checks it before upload", () => {
  it("accepts a static PNG or WebP", () => {
    expect(floatingWidgetMediaProblem(fileOf(10, "image/png"), "static")).toBe(
      null,
    );
    expect(
      floatingWidgetMediaProblem(fileOf(10, "image/webp"), "static"),
    ).toBeNull();
  });

  it("refuses a static GIF or JPEG", () => {
    expect(
      floatingWidgetMediaProblem(fileOf(10, "image/gif"), "static"),
    ).toMatch(/png or webp/i);
    expect(
      floatingWidgetMediaProblem(fileOf(10, "image/jpeg"), "static"),
    ).toMatch(/png or webp/i);
  });

  it("accepts an animated GIF or WebP at exactly 300 KB", () => {
    expect(
      floatingWidgetMediaProblem(
        fileOf(FLOATING_WIDGET_ANIMATED_MAX_BYTES, "image/gif"),
        "animated",
      ),
    ).toBeNull();
    expect(
      floatingWidgetMediaProblem(fileOf(10, "image/webp"), "animated"),
    ).toBeNull();
  });

  it("refuses an animated file over 300 KB or of another type", () => {
    expect(
      floatingWidgetMediaProblem(
        fileOf(FLOATING_WIDGET_ANIMATED_MAX_BYTES + 1, "image/gif"),
        "animated",
      ),
    ).toMatch(/300 KB/);
    expect(
      floatingWidgetMediaProblem(fileOf(10, "image/png"), "animated"),
    ).toMatch(/gif or webp/i);
  });
});

describe("uploadFloatingWidgetMedia > given a picked file > then returns the stored https URL", () => {
  it("POSTs multipart under the `file` field and returns `url`", async () => {
    postMock.mockResolvedValue({
      data: { url: "https://media.gogocash.co/floating-widget/a.png" },
    });
    const file = fileOf(10, "image/png", "a.png");

    const url = await uploadFloatingWidgetMedia(file, "static");

    expect(url).toBe("https://media.gogocash.co/floating-widget/a.png");
    expect(FLOATING_WIDGET_MEDIA_FIELD).toBe("file");
    expect(ADMIN_FLOATING_WIDGET_MEDIA_PATH).toBe(
      "/admin/floating-widget/media",
    );
    const [path, body, config] = postMock.mock.calls[0] ?? [];
    // The slot is named explicitly so the API applies that slot's rules: an
    // animated WebP picked for the still slot is refused, not re-routed.
    expect(path).toBe("/admin/floating-widget/media?kind=static");
    expect(body).toBeInstanceOf(FormData);
    expect((body as FormData).get("file")).toBe(file);
    expect(config?.timeout).toBe(120_000);
  });

  it("names the animated slot for an animated upload", async () => {
    postMock.mockResolvedValue({
      data: { url: "https://media.gogocash.co/floating-widget/a.gif" },
    });

    await uploadFloatingWidgetMedia(fileOf(10, "image/gif"), "animated");

    expect(postMock.mock.calls[0]?.[0]).toBe(
      "/admin/floating-widget/media?kind=animated",
    );
  });

  it("given an animated file over 300 KB > then refuses without uploading", async () => {
    await expect(
      uploadFloatingWidgetMedia(
        fileOf(FLOATING_WIDGET_ANIMATED_MAX_BYTES + 1, "image/gif"),
        "animated",
      ),
    ).rejects.toThrow(/300 KB/);
    expect(postMock).not.toHaveBeenCalled();
  });

  it("given the server answers with no url or a non-https url > then throws instead of reporting success", async () => {
    postMock.mockResolvedValue({ data: { url: "" } });
    await expect(
      uploadFloatingWidgetMedia(fileOf(10, "image/png"), "static"),
    ).rejects.toThrow(/image url/i);

    postMock.mockResolvedValue({
      data: { url: "http://media.gogocash.co/a.png" },
    });
    await expect(
      uploadFloatingWidgetMedia(fileOf(10, "image/png"), "static"),
    ).rejects.toThrow(/image url/i);
  });
});
