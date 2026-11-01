import { afterEach, describe, expect, it, vi } from "vitest";

import { encode as uqrEncode } from "uqr";

import {
  INVITE_QR_BORDER,
  INVITE_QR_ECC,
  canDrawInviteQr,
  downloadInviteQrPng,
  encodeInviteQr,
  inviteQrEncodedText,
  inviteQrFileName,
  loadInviteQrEncoder,
  paintInviteQr,
} from "./inviteQr";

describe("inviteQr (#3482)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("names the PNG gogocash-invite-<CODE>.png", () => {
    expect(inviteQrFileName("K7M2QX")).toBe("gogocash-invite-K7M2QX.png");
  });

  it("draws only https invite URLs", () => {
    expect(canDrawInviteQr("https://app.gogocash.co/?ref=K7M2QX")).toBe(true);
    expect(canDrawInviteQr("http://localhost:19006/?ref=K7M2QX")).toBe(false);
    expect(canDrawInviteQr("")).toBe(false);
  });

  it("encodes exactly the invite link Copy copies", async () => {
    const inviteUrl = "https://app.gogocash.co/?ref=K7M2QX";
    expect(inviteQrEncodedText(inviteUrl)).toBe(inviteUrl);

    const matrix = await encodeInviteQr(inviteUrl);
    expect(matrix).not.toBeNull();
    expect(matrix!.text).toBe(inviteUrl);

    const direct = uqrEncode(inviteUrl, {
      ecc: INVITE_QR_ECC,
      border: INVITE_QR_BORDER,
    });
    expect(matrix!.data).toEqual(direct.data);
    expect(matrix!.size).toBe(direct.size);
  });

  it("loads uqr only through the dynamic encoder helper", async () => {
    const mod = await loadInviteQrEncoder();
    expect(typeof mod.encode).toBe("function");
    expect(mod.encode("https://app.gogocash.co/?ref=A")).toMatchObject({
      size: expect.any(Number),
      data: expect.any(Array),
    });
  });

  it("refuses to encode a non-https invite URL", async () => {
    await expect(
      encodeInviteQr("http://localhost:19006/?ref=K7M2QX"),
    ).resolves.toBeNull();
  });

  it("paints dark modules on a white plate", () => {
    const calls: Array<{
      fill: string;
      x: number;
      y: number;
      w: number;
      h: number;
    }> = [];
    let fillStyle = "";
    const ctx = {
      set fillStyle(value: string) {
        fillStyle = value;
      },
      get fillStyle() {
        return fillStyle;
      },
      fillRect(x: number, y: number, w: number, h: number) {
        calls.push({ fill: fillStyle, x, y, w, h });
      },
    } as CanvasRenderingContext2D;

    paintInviteQr(
      ctx,
      {
        size: 2,
        data: [
          [true, false],
          [false, true],
        ],
      },
      10,
    );

    expect(calls[0]).toEqual({
      fill: "#ffffff",
      x: 0,
      y: 0,
      w: 20,
      h: 20,
    });
    expect(calls.filter((c) => c.fill === "#000000")).toEqual([
      { fill: "#000000", x: 0, y: 0, w: 10, h: 10 },
      { fill: "#000000", x: 10, y: 10, w: 10, h: 10 },
    ]);
  });

  it("download saves gogocash-invite-<CODE>.png with no network", async () => {
    const click = vi.fn();
    const toDataURL = vi.fn(() => "data:image/png;base64,qq");
    const getContext = vi.fn(() => ({
      fillStyle: "",
      fillRect: vi.fn(),
    }));
    const created: Array<{ tag: string; props: Record<string, unknown> }> = [];
    const doc = {
      createElement(tag: string) {
        const el: Record<string, unknown> = {
          tag,
          click,
          style: {},
          set width(_v: number) {},
          set height(_v: number) {},
          getContext,
          toDataURL,
        };
        created.push({ tag, props: el });
        return el;
      },
    } as unknown as Document;

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("download must not fetch");
    });

    await expect(
      downloadInviteQrPng("https://app.gogocash.co/?ref=K7M2QX", "K7M2QX", doc),
    ).resolves.toBe(true);

    const anchor = created.find((c) => c.tag === "a");
    expect(anchor?.props.download).toBe("gogocash-invite-K7M2QX.png");
    expect(anchor?.props.href).toBe("data:image/png;base64,qq");
    expect(click).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
