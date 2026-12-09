// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MotionReadyProbe, waitForMotion } from "../testing/motion";
import DetailPanel from "./DetailPanel";
import MotionRoot from "./MotionRoot";
import ProofPhoto, { type Proof } from "./ProofPhoto";

afterEach(() => {
  cleanup();
});

const photos: Proof[] = [
  {
    key: "order",
    label: "Order page",
    src: "https://example.com/order-page.webp",
    fileName: "order-page.webp",
    uploadedAt: new Date(2026, 9, 14, 20, 41),
    uploadedBy: "the member",
  },
  {
    key: "slip",
    label: "Payment slip",
    src: "https://example.com/payment-slip.webp",
    fileName: "payment-slip.webp",
    uploadedAt: new Date(2026, 9, 14, 20, 41),
    uploadedBy: "the member",
  },
];

describe("redesign ProofPhoto", () => {
  it("given no photos > then No proof attached in ink-muted", () => {
    render(<ProofPhoto photos={[]} />);
    expect(screen.getByText("No proof attached").className).toContain(
      "text-ggc-ink-muted",
    );
  });

  it("shows a labelled thumbnail per photo with view and save names on both aria-label and title", () => {
    render(<ProofPhoto photos={photos} brand="Shopee TH" />);
    const view = screen.getByRole("button", { name: "View order page photo" });
    expect(view.getAttribute("title")).toBe("View order page photo");
    expect(view.className).toContain("cursor-zoom-in");
    expect(screen.getByText("Payment slip")).toBeTruthy();
    const save = screen.getByRole("link", { name: "Save payment slip photo" });
    expect(save.getAttribute("title")).toBe("Save payment slip photo");
    expect(save.getAttribute("href")).toBe(
      "https://example.com/payment-slip.webp",
    );
    expect(save.getAttribute("download")).toBe("payment-slip.webp");
  });

  it("opens the viewer with the title, who uploaded it, when, and the file name", () => {
    render(<ProofPhoto photos={photos} brand="Shopee TH" />);
    fireEvent.click(
      screen.getByRole("button", { name: "View payment slip photo" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Payment slip · Shopee TH",
    });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(
      within(dialog).getByText(
        "Uploaded by the member · 14/10/2026 · 20:41 · payment-slip.webp",
      ),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole("img", { name: "Payment slip photo" }),
    ).toBeTruthy();
    // #5467: the kit Dialog's rule, focus in on its first control (the
    // footer's Close, since the body holds only the photo), never the close icon.
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(
      within(dialog).getByRole("button", { name: "Close photo" }),
    );
  });

  it("closes on Close, on the close icon and on Escape, and returns focus to the thumbnail", () => {
    render(<ProofPhoto photos={photos} />);
    const view = screen.getByRole("button", { name: "View order page photo" });

    fireEvent.click(view);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(view);

    fireEvent.click(view);
    fireEvent.click(screen.getByRole("button", { name: "Close photo" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(view);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("given a save handler > then the thumbnail and the viewer save through it", () => {
    const onSave = vi.fn();
    render(<ProofPhoto photos={photos} onSave={onSave} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Save order page photo" }),
    );
    expect(onSave).toHaveBeenLastCalledWith(photos[0]);

    fireEvent.click(
      screen.getByRole("button", { name: "View payment slip photo" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save photo" }));
    expect(onSave).toHaveBeenLastCalledWith(photos[1]);
  });
});

describe("redesign ProofPhoto: the viewer is drawn in the kit Dialog (#5467)", () => {
  it("is the kit's shell, drawn at the body through a portal, not in place", () => {
    const { container } = render(
      <div data-testid="column">
        <ProofPhoto photos={photos} />
      </div>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "View order page photo" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Order page" });
    expect(container.contains(dialog)).toBe(false);
    expect(document.body.contains(dialog)).toBe(true);
  });

  it("Tab and Shift+Tab wrap inside the viewer", async () => {
    const user = userEvent.setup();
    render(<ProofPhoto photos={photos} />);
    await user.click(
      screen.getByRole("button", { name: "View order page photo" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Order page" });
    const controls = [
      ...dialog.querySelectorAll<HTMLElement>("button, a[href]"),
    ];
    const first = controls[0]!;
    const last = controls[controls.length - 1]!;
    last.focus();
    await user.tab();
    expect(first).toHaveFocus();
    await user.tab({ shift: true });
    expect(last).toHaveFocus();
  });

  it("a press on the dimmed page is held: the viewer stays open", () => {
    render(<ProofPhoto photos={photos} />);
    fireEvent.click(
      screen.getByRole("button", { name: "View order page photo" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Order page" });
    const scrim = dialog.parentElement as HTMLElement;
    fireEvent.mouseDown(scrim);
    fireEvent.click(scrim);
    expect(screen.getByRole("dialog", { name: "Order page" })).toBe(dialog);
  });

  it("inside a claim panel, one Escape closes only the viewer, the panel stays open, and focus is back on the thumbnail", async () => {
    const user = userEvent.setup();
    const closePanel = vi.fn();
    render(
      <DetailPanel open title="Claim 4419023" onClose={closePanel}>
        <ProofPhoto photos={photos} />
      </DetailPanel>,
    );
    const view = screen.getByRole("button", { name: "View order page photo" });
    await user.click(view);
    expect(screen.getByRole("dialog", { name: "Order page" })).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Order page" })).toBeNull();
    expect(closePanel).not.toHaveBeenCalled();
    expect(view).toHaveFocus();
  });
});

/**
 * #5709 M2 (review round 1, M1): the viewer is the kit's own open state, so
 * inside the frame's loaded MotionRoot it plays the dialog's exit itself.
 * Focus is back on the thumbnail at once, and the leaving viewer takes no
 * focus, keys or presses.
 */
describe("redesign ProofPhoto motion (#5709 M2)", () => {
  async function openInMotion() {
    render(
      <MotionRoot>
        <MotionReadyProbe />
        <ProofPhoto photos={photos} brand="Shopee TH" />
      </MotionRoot>,
    );
    await waitForMotion();
    const view = screen.getByRole("button", { name: "View order page photo" });
    view.focus();
    fireEvent.click(view);
    const dialog = screen.getByRole("dialog", {
      name: "Order page · Shopee TH",
    });
    return { view, dialog, scrim: dialog.parentElement as HTMLElement };
  }

  it("given Close in a loaded motion root > then focus is back on the thumbnail at once, and the leaving viewer is inert, hidden from assistive tech, deaf to Escape, and gone once it has faded", async () => {
    const { view, dialog, scrim } = await openInMotion();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(view).toHaveFocus();
    expect(dialog.isConnected).toBe(true);
    expect(scrim.hasAttribute("inert")).toBe(true);
    expect(scrim.getAttribute("aria-hidden")).toBe("true");
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(dialog.isConnected).toBe(false), {
      timeout: 5000,
    });
    expect(view).toHaveFocus();
  });

  it("given no motion root (a page outside the frame) > then Close takes the viewer off the page in the same render, as before", () => {
    render(<ProofPhoto photos={photos} />);
    const view = screen.getByRole("button", { name: "View order page photo" });
    fireEvent.click(view);
    const dialog = screen.getByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(dialog.isConnected).toBe(false);
  });

  it("given the same photo opened again while its viewer leaves > then a new viewer opens with focus inside and hears Escape, and the leaving one stays inert", async () => {
    const { view, dialog: leaving } = await openInMotion();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(view);
    const dialog = screen.getByRole("dialog", {
      name: "Order page · Shopee TH",
    });
    expect(dialog).not.toBe(leaving);
    expect(leaving.isConnected).toBe(true);
    expect(leaving.parentElement?.hasAttribute("inert")).toBe(true);
    expect(dialog.parentElement?.hasAttribute("inert")).toBe(false);
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(view).toHaveFocus();
  });

  it("drops unsafe javascript: and SVG data: URLs instead of rendering img or download href", () => {
    render(
      <ProofPhoto
        photos={[
          {
            key: "bad-js",
            label: "Order page",
            src: "javascript:alert(1)",
            fileName: "bad.png",
          },
          {
            key: "bad-svg",
            label: "Payment slip",
            src: "data:image/svg+xml;base64,PHN2Zz4=",
            fileName: "bad.svg",
          },
        ]}
      />,
    );
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "View order page photo" }),
    );
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByRole("img")).toBeNull();
    expect(within(dialog).queryByRole("link")).toBeNull();
  });
});
