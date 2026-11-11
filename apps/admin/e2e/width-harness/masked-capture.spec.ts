import fs from "node:fs/promises";

import { expect, type Page, type Request } from "@playwright/test";

import {
  PLANTED,
  PLANTED_NEEDLES,
  decodedBytes,
  distinctColours,
  drawnWords,
  hasColour,
  leaked,
} from "./capture";
import { test } from "./fixtures";
import type { HarnessTheme } from "./model";

/**
 * Masked screenshot (#5710 E4), judged in a real browser on a page with planted
 * personal data: `npm run test:capture`.
 *
 * Alert routing has a card that draws the kit's error line when its read
 * fails, and the error line carries "Report this problem". The read is made to
 * fail here and the "is an address set" read is made to say yes, so the panel
 * offers Add a screenshot. Then personal data is planted in the page: a name and
 * a phone number the page marks with `data-personal`, the same name again in a
 * heading no page marked, a typed email in a field, and a red photo.
 *
 * The picture is judged without OCR, three ways:
 * 1. The canvas was never asked to draw it. `fillText` is hooked in the page
 *    before any script runs, and the words it was given are the picture's
 *    words: the planted ones are not among them, and the control text is.
 * 2. The pixels where a marked element sits are one solid colour, and the
 *    photo's red is nowhere in the picture.
 * 3. Nothing was sent: no request carried the picture until Send was pressed,
 *    and then the one request that did is the one the admin made.
 *
 * `reducedMotion` is on (the width harness's setting) so that nothing is
 * mid-slide when the picture is taken.
 */

/** The Alert routing page (the harness route list names it by its heading). */
const ALERT_ROUTING = "/notifications?tab=ops";
const SEND_PATH = "/admin/problem-reports";
const PHOTO = [200, 20, 20] as const;
const PLANTED_ID = "planted";

type Box = { x: number; y: number; w: number; h: number };

async function settle(page: Page): Promise<void> {
  await page
    .waitForLoadState("networkidle", { timeout: 15_000 })
    .catch(() => {});
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(300);
}

/** Before any script runs: the theme, and a record of every string a canvas draws. */
async function hookPage(page: Page, theme: HarnessTheme): Promise<void> {
  await page.addInitScript((value) => {
    try {
      window.localStorage.setItem("theme", value);
    } catch {
      // Storage blocked: the project's colorScheme still applies.
    }
  }, theme);
  await page.addInitScript(() => {
    const drawn: string[] = [];
    (window as unknown as { __drawnText: string[] }).__drawnText = drawn;
    const contexts = [
      CanvasRenderingContext2D,
      (window as unknown as { OffscreenCanvasRenderingContext2D?: unknown })
        .OffscreenCanvasRenderingContext2D as
        typeof CanvasRenderingContext2D | undefined,
    ].filter(Boolean) as Array<typeof CanvasRenderingContext2D>;
    for (const context of contexts) {
      for (const method of ["fillText", "strokeText"] as const) {
        const original = context.prototype[method];
        context.prototype[method] = function (
          this: CanvasRenderingContext2D,
          text: string,
          ...rest: [number, number, number?]
        ) {
          drawn.push(String(text));
          return original.call(this, text, ...rest);
        };
      }
    }
  });
}

/** Routes: the email read fails (so the error line shows), Send is offered, and Send itself is caught. */
async function routeProblemReports(page: Page): Promise<unknown[]> {
  const sent: unknown[] = [];
  const answer = (
    route: import("@playwright/test").Route,
    body: unknown,
    status = 200,
  ) =>
    route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  await page.route(
    (url) => url.pathname.endsWith(`${SEND_PATH}/email`),
    (route) =>
      route.request().method() === "GET"
        ? answer(
            route,
            {
              statusCode: 500,
              message: "Internal server error",
              timestamp: "2026-11-11T00:00:00.000Z",
              path: `${SEND_PATH}/email`,
            },
            500,
          )
        : route.fallback(),
  );
  await page.route(
    (url) => url.pathname.endsWith(`${SEND_PATH}/availability`),
    (route) => answer(route, { available: true }),
  );
  await page.route(
    (url) => url.pathname.endsWith(SEND_PATH),
    (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      sent.push(route.request().postDataJSON());
      return answer(route, { ok: true, report_id: "0".repeat(24) });
    },
  );
  return sent;
}

/** Plants the personal data and a control line in a box fixed to the window. */
async function plant(page: Page): Promise<Record<string, Box>> {
  return page.evaluate(
    ({ planted, photo, id }) => {
      const host = document.createElement("div");
      host.id = id;
      host.style.cssText =
        "position:fixed;left:12px;top:64px;width:300px;z-index:60;box-sizing:border-box;padding:10px;display:flex;flex-direction:column;gap:6px;background:rgb(255,255,255);color:rgb(20,20,20);border:2px solid rgb(0,128,64);font:16px/24px system-ui, sans-serif;";
      const add = <K extends keyof HTMLElementTagNameMap>(
        tag: K,
        elementId: string,
        setup: (el: HTMLElementTagNameMap[K]) => void,
      ) => {
        const el = document.createElement(tag);
        el.id = elementId;
        setup(el);
        host.append(el);
        return el;
      };
      add("span", "pii-name", (el) => {
        el.setAttribute("data-personal", "");
        el.style.display = "inline-block";
        el.textContent = planted.name;
      });
      add("span", "pii-phone", (el) => {
        el.setAttribute("data-personal", "");
        el.style.display = "inline-block";
        el.textContent = planted.phone;
      });
      add("h2", "pii-heading", (el) => {
        el.style.cssText = "margin:0;font:700 16px/24px system-ui, sans-serif;";
        el.textContent = `Member ${planted.name} updated`;
      });
      add("input", "pii-typed", (el) => {
        el.value = planted.typed;
        el.style.cssText =
          "box-sizing:border-box;width:100%;height:32px;border:1px solid rgb(120,120,120);padding:0 8px;font:16px system-ui, sans-serif;";
      });
      add("img", "pii-photo", (el) => {
        const canvas = document.createElement("canvas");
        canvas.width = 64;
        canvas.height = 48;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.fillStyle = `rgb(${photo.join(",")})`;
          ctx.fillRect(0, 0, 64, 48);
        }
        el.src = canvas.toDataURL("image/png");
        el.width = 64;
        el.height = 48;
        el.alt = "";
      });
      add("p", "control", (el) => {
        el.style.margin = "0";
        el.textContent = planted.control;
      });
      document.body.append(host);
      const boxes: Record<string, Box> = {};
      for (const elementId of [
        "pii-name",
        "pii-phone",
        "pii-heading",
        "pii-typed",
        "pii-photo",
        "control",
      ]) {
        const r = (
          document.getElementById(elementId) as HTMLElement
        ).getBoundingClientRect();
        boxes[elementId] = { x: r.left, y: r.top, w: r.width, h: r.height };
      }
      return boxes;
    },
    { planted: PLANTED, photo: PHOTO, id: PLANTED_ID },
  );
}

async function openReportPanel(page: Page): Promise<void> {
  const toggle = page
    .getByRole("button", { name: "Report this problem" })
    .first();
  await expect(toggle, "the failed read draws an error line").toBeVisible();
  await toggle.click();
  await expect(
    page.getByRole("button", { name: "Add a screenshot" }),
    "Send is offered, so Add a screenshot is",
  ).toBeVisible();
}

/** Presses Add a screenshot and returns the picture's address and how long it took. */
async function takePicture(
  page: Page,
): Promise<{ src: string; milliseconds: number }> {
  const started = Date.now();
  await page.getByRole("button", { name: "Add a screenshot" }).click();
  const preview = page.getByRole("img", { name: /^Screenshot of this page/ });
  await expect(preview, "the picture was made").toBeVisible({
    timeout: 30_000,
  });
  const src = (await preview.getAttribute("src")) ?? "";
  return { src, milliseconds: Date.now() - started };
}

/** What a picture holds where each box sits: its colours, and whether the photo's red is in it. */
async function inspect(
  page: Page,
  src: string,
  boxes: Record<string, Box>,
): Promise<{
  width: number;
  height: number;
  regions: Record<string, { rgba: number[] }>;
}> {
  return page.evaluate(
    async ({ address, rects }) => {
      const image = new Image();
      image.src = address;
      await image.decode();
      const scale = image.naturalWidth / window.innerWidth;
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("no 2d canvas");
      ctx.drawImage(image, 0, 0);
      const regions: Record<string, { rgba: number[] }> = {};
      for (const [name, r] of Object.entries(rects)) {
        // Two device pixels in from every edge: a block's rounded or blended edge is not its body.
        const x = Math.ceil(r.x * scale) + 2;
        const y = Math.ceil(r.y * scale) + 2;
        const w = Math.max(1, Math.floor(r.w * scale) - 4);
        const h = Math.max(1, Math.floor(r.h * scale) - 4);
        regions[name] = { rgba: [...ctx.getImageData(x, y, w, h).data] };
      }
      return {
        width: image.naturalWidth,
        height: image.naturalHeight,
        regions,
      };
    },
    { address: src, rects: boxes },
  );
}

test.describe("Add a screenshot on a page with planted personal data", () => {
  test("the picture holds none of it, and nothing leaves the browser until Send", async ({
    page,
    theme,
  }, testInfo) => {
    const bodies: string[] = [];
    page.on("request", (request: Request) => {
      if (request.method() !== "GET") bodies.push(request.postData() ?? "");
    });
    await hookPage(page, theme);
    const sent = await routeProblemReports(page);
    await page.goto(ALERT_ROUTING);
    await settle(page);

    const boxes = await plant(page);
    await openReportPanel(page);
    // The panel is open and the page is planted; nothing has been sent.
    expect(sent).toHaveLength(0);

    const { src, milliseconds } = await takePicture(page);

    // 3. Nothing left the browser: the picture exists, and no request has it.
    expect(sent, "no send until Send is pressed").toHaveLength(0);
    expect(bodies.join("\n")).not.toContain("data:image/png");

    // The picture is a PNG the API takes.
    expect(src.startsWith("data:image/png;base64,")).toBe(true);
    expect(decodedBytes(src)).toBeLessThanOrEqual(2 * 1024 * 1024);
    const picture = Buffer.from(src.slice(src.indexOf(",") + 1), "base64");
    expect(picture.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    const file = testInfo.outputPath(
      `masked-capture-${testInfo.project.name}.png`,
    );
    await fs.writeFile(file, picture);
    await testInfo.attach("masked-capture", {
      path: file,
      contentType: "image/png",
    });
    testInfo.annotations.push({
      type: "capture",
      description: `${milliseconds} ms, ${picture.length} bytes`,
    });
    expect(milliseconds, "the picture took too long").toBeLessThan(20_000);

    // 1. The canvas was never asked to draw it.
    const drawn = await page.evaluate(
      () => (window as unknown as { __drawnText: string[] }).__drawnText,
    );
    const words = drawnWords(drawn);
    expect(leaked(words, PLANTED_NEEDLES), "planted words were drawn").toEqual(
      [],
    );
    expect(words, "the control text was drawn").toContain(
      PLANTED.control.replaceAll(" ", ""),
    );

    // 2. Where a marked element sits there is one solid colour; the same name in
    // an unmarked heading is covered too; the photo is not in the picture.
    const seen = await inspect(page, src, boxes);
    const colours = (name: string) => distinctColours(seen.regions[name].rgba);
    expect(colours("pii-name"), "the marked name is a solid block").toBe(1);
    expect(colours("pii-phone"), "the marked phone is a solid block").toBe(1);
    expect(colours("control"), "the control text is drawn").toBeGreaterThan(3);
    expect(
      colours("pii-heading"),
      "the heading's other words are drawn around the covered name",
    ).toBeGreaterThan(3);
    expect(
      hasColour(seen.regions["pii-photo"].rgba, PHOTO),
      "the photo's colour is in the picture",
    ).toBe(false);
    expect(
      Object.values(seen.regions).some((region) =>
        hasColour(region.rgba, PHOTO),
      ),
    ).toBe(false);

    // The page is as it was: the capture read it and changed nothing.
    expect(
      await page.evaluate(() => ({
        name: document.getElementById("pii-name")?.textContent,
        typed: (document.getElementById("pii-typed") as HTMLInputElement).value,
        marked: document.querySelectorAll("[data-personal]").length,
      })),
    ).toEqual({ name: PLANTED.name, typed: PLANTED.typed, marked: 2 });

    // Send posts it, once, with the report and none of the planted data.
    await page.getByRole("button", { name: "Send to Super Admin" }).click();
    await expect(page.getByText(/Sent to a Super Admin\./)).toBeVisible();
    expect(sent).toHaveLength(1);
    const body = sent[0] as Record<string, string>;
    expect(Object.keys(body).sort()).toEqual(
      ["error_code", "report", "request_id", "route", "screenshot"].sort(),
    );
    expect(body.screenshot).toBe(src);
    expect(body.report).not.toContain("data:image");
    expect(leaked(body.report, PLANTED_NEEDLES)).toEqual([]);
  });

  test("Copy for AI copies no picture", async ({ page, theme, context }) => {
    await context
      .grantPermissions(["clipboard-read", "clipboard-write"])
      .catch(() => {});
    await hookPage(page, theme);
    await routeProblemReports(page);
    await page.goto(ALERT_ROUTING);
    await settle(page);
    await plant(page);
    await openReportPanel(page);
    await takePicture(page);

    await page.getByRole("button", { name: "Copy for AI" }).click();
    await expect(page.getByText(/Copied\./)).toBeVisible();

    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toMatch(/^## GoGoCash admin problem report/);
    expect(copied).not.toContain("data:image");
    expect(copied).not.toContain("iVBORw0KGgo");
  });

  test("a long page is captured in time, from what is in the window", async ({
    page,
    theme,
  }, testInfo) => {
    await hookPage(page, theme);
    await routeProblemReports(page);
    await page.goto(ALERT_ROUTING);
    await settle(page);
    // 3,000 rows of 6 cells below the page: 21,000 elements outside the window.
    await page.evaluate(() => {
      const list = document.createElement("div");
      list.id = "long";
      list.style.cssText = "position:absolute;left:0;top:4000px;width:600px;";
      for (let row = 0; row < 3000; row += 1) {
        const line = document.createElement("div");
        line.style.cssText = "display:flex;gap:8px;height:24px;";
        for (let cell = 0; cell < 6; cell += 1) {
          const span = document.createElement("span");
          span.textContent = `r${row}c${cell}`;
          line.append(span);
        }
        list.append(line);
      }
      document.body.append(list);
    });
    await plant(page);
    await openReportPanel(page);

    const { src, milliseconds } = await takePicture(page);

    testInfo.annotations.push({
      type: "capture",
      description: `${milliseconds} ms with 21,000 elements below the window`,
    });
    expect(src.startsWith("data:image/png;base64,")).toBe(true);
    expect(milliseconds).toBeLessThan(10_000);
    const drawn = await page.evaluate(
      () => (window as unknown as { __drawnText: string[] }).__drawnText,
    );
    expect(drawnWords(drawn)).not.toContain("r2999c5");
  });
});
