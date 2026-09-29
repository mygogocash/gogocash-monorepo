import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ OS: "web" as string }));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return platform.OS;
    },
  },
}));

import { startImageDownloadDeterrent } from "@mobile/security/imageDownloadDeterrent";

type Listener = (event: Event) => void;

function makeDocumentMock() {
  const listeners = new Map<string, Set<Listener>>();
  const documentMock = {
    addEventListener: vi.fn(
      (
        type: string,
        listener: Listener,
        options?: boolean | AddEventListenerOptions,
      ) => {
        const set = listeners.get(type) ?? new Set();
        set.add(listener);
        listeners.set(type, set);
        void options;
      },
    ),
    removeEventListener: vi.fn(
      (
        type: string,
        listener: Listener,
        options?: boolean | EventListenerOptions,
      ) => {
        listeners.get(type)?.delete(listener);
        void options;
      },
    ),
    dispatch(type: string, target: EventTarget | null) {
      const event = {
        target,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
      } as Event & { defaultPrevented: boolean; preventDefault(): void };
      for (const listener of listeners.get(type) ?? []) {
        listener(event);
      }
      return event;
    },
  };
  return documentMock;
}

describe("startImageDownloadDeterrent (#1264)", () => {
  let documentMock: ReturnType<typeof makeDocumentMock>;
  let teardown: (() => void) | undefined;

  beforeEach(() => {
    platform.OS = "web";
    documentMock = makeDocumentMock();
    vi.stubGlobal("document", documentMock);
  });

  afterEach(() => {
    teardown?.();
    teardown = undefined;
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("startImageDownloadDeterrent > given native Platform.OS > then is a no-op teardown", () => {
    platform.OS = "ios";
    teardown = startImageDownloadDeterrent();

    expect(documentMock.addEventListener).not.toHaveBeenCalled();
    expect(() => teardown?.()).not.toThrow();
  });

  it("startImageDownloadDeterrent > given web > then registers capture-phase contextmenu and dragstart guards", () => {
    teardown = startImageDownloadDeterrent();

    expect(documentMock.addEventListener).toHaveBeenCalledWith(
      "contextmenu",
      expect.any(Function),
      true,
    );
    expect(documentMock.addEventListener).toHaveBeenCalledWith(
      "dragstart",
      expect.any(Function),
      true,
    );
  });

  it("startImageDownloadDeterrent > given an IMG target > then prevents contextmenu and dragstart", () => {
    teardown = startImageDownloadDeterrent();
    const img = { tagName: "IMG" } as unknown as Element;

    expect(documentMock.dispatch("contextmenu", img).defaultPrevented).toBe(
      true,
    );
    expect(documentMock.dispatch("dragstart", img).defaultPrevented).toBe(true);
  });

  it("startImageDownloadDeterrent > given a descendant of [data-expoimage] > then prevents save gestures", () => {
    teardown = startImageDownloadDeterrent();
    const child = {
      tagName: "DIV",
      closest: (selector: string) =>
        selector === "[data-expoimage]"
          ? ({ tagName: "DIV" } as Element)
          : null,
    } as unknown as Element;

    expect(documentMock.dispatch("contextmenu", child).defaultPrevented).toBe(
      true,
    );
  });

  it("startImageDownloadDeterrent > given a non-image target > then leaves the gesture alone", () => {
    teardown = startImageDownloadDeterrent();
    const plain = {
      tagName: "BUTTON",
      closest: () => null,
    } as unknown as Element;

    expect(documentMock.dispatch("contextmenu", plain).defaultPrevented).toBe(
      false,
    );
  });

  it("startImageDownloadDeterrent > given teardown > then removes both capture listeners", () => {
    teardown = startImageDownloadDeterrent();
    const onContext = documentMock.addEventListener.mock.calls.find(
      (call) => call[0] === "contextmenu",
    )?.[1];
    const onDrag = documentMock.addEventListener.mock.calls.find(
      (call) => call[0] === "dragstart",
    )?.[1];

    teardown();
    teardown = undefined;

    expect(documentMock.removeEventListener).toHaveBeenCalledWith(
      "contextmenu",
      onContext,
      true,
    );
    expect(documentMock.removeEventListener).toHaveBeenCalledWith(
      "dragstart",
      onDrag,
      true,
    );
  });
});

describe("image download deterrent wiring (#1264)", () => {
  it("keeps the deterrent in the app bundle so CSP script-src can drop unsafe-inline", () => {
    const layout = readFileSync(
      path.resolve(__dirname, "../../app/_layout.tsx"),
      "utf8",
    );
    // The root layout runs the web launch handoffs (web only), which start it.
    const webLaunchHandoffs = readFileSync(
      path.resolve(__dirname, "../launch/webLaunchHandoffs.web.ts"),
      "utf8",
    );
    const indexHtml = readFileSync(
      path.resolve(__dirname, "../../public/index.html"),
      "utf8",
    );

    expect(layout).toContain("startWebLaunchHandoffs()");
    expect(webLaunchHandoffs).toContain(
      'import { startImageDownloadDeterrent } from "@mobile/security/imageDownloadDeterrent"',
    );
    expect(webLaunchHandoffs).toContain("startImageDownloadDeterrent()");
    // The inline script must stay gone — bringing it back forces 'unsafe-inline'
    // back into script-src (or a new hash pin that this suite would not own).
    expect(indexHtml).not.toMatch(/addEventListener\(\s*['"]contextmenu['"]/i);
    expect(indexHtml).toMatch(/moved into the app bundle/i);
  });
});
