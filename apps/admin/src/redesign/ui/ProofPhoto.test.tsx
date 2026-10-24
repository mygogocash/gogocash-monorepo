// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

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
    // Focus moves to the close button.
    expect(document.activeElement).toBe(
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
