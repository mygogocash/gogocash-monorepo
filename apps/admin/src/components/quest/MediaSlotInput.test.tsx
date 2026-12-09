// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MediaSlotInput } from "./MediaSlotInput";
import { QUEST_BANNER_FIELDS } from "./questBannerFields";

afterEach(cleanup);

const heroField = QUEST_BANNER_FIELDS.find(
  (field) => field.slotKey === "banner_en",
)!;

function renderSlot(overrides: Partial<Parameters<typeof MediaSlotInput>[0]>) {
  return render(
    <MediaSlotInput
      field={heroField}
      currentUrl={null}
      provenance={undefined}
      file={null}
      creatingNew={false}
      disabled={false}
      onSelect={() => {}}
      {...overrides}
    />,
  );
}

describe("MediaSlotInput", () => {
  describe("the three states", () => {
    it("reports Set with provenance when a managed asset backs the slot", () => {
      renderSlot({
        currentUrl: "https://cdn.example.com/hero.png",
        provenance: {
          sha256: "c".repeat(64),
          original_name: "hero-july.png",
          uploaded_at: "2026-07-01T00:00:00.000Z",
        },
      });

      expect(screen.getByText("Set")).toBeInTheDocument();
      expect(screen.getByText(/hero-july\.png/)).toBeInTheDocument();
    });

    it("reports Legacy when an image exists with no provenance recorded", () => {
      renderSlot({
        currentUrl: "https://cdn.example.com/old-hero.png",
        provenance: undefined,
      });

      expect(screen.getByText("Legacy")).toBeInTheDocument();
      expect(screen.queryByText("Set")).not.toBeInTheDocument();
    });

    it("reports Unset when there is no image at all", () => {
      renderSlot({ currentUrl: null, provenance: undefined });

      expect(screen.getByText("Unset")).toBeInTheDocument();
      expect(screen.queryByRole("img")).not.toBeInTheDocument();
    });

    // The distinction the old `hasExistingBanner` flag could not make: it
    // conflated "no image" with "an image we know nothing about".
    it("separates Legacy from Unset even though both lack provenance", () => {
      const { unmount } = renderSlot({ currentUrl: "https://cdn/x.png" });
      expect(screen.getByText("Legacy")).toBeInTheDocument();
      unmount();

      renderSlot({ currentUrl: null });
      expect(screen.getByText("Unset")).toBeInTheDocument();
    });
  });

  describe("selecting a file", () => {
    it("passes the chosen file to onSelect", () => {
      const onSelect = vi.fn();
      renderSlot({ onSelect });
      const file = new File(["x"], "new-hero.png", { type: "image/png" });

      fireEvent.change(screen.getByLabelText(heroField.label), {
        target: { files: [file] },
      });

      expect(onSelect).toHaveBeenCalledWith(file);
    });

    it("passes null when the selection is cleared", () => {
      const onSelect = vi.fn();
      renderSlot({ onSelect });

      fireEvent.change(screen.getByLabelText(heroField.label), {
        target: { files: [] },
      });

      expect(onSelect).toHaveBeenCalledWith(null);
    });

    it("previews the pending file alongside the current image", () => {
      renderSlot({
        currentUrl: "https://cdn.example.com/hero.png",
        file: new File(["x"], "new-hero.png", { type: "image/png" }),
      });

      expect(screen.getByAltText(/new/i)).toBeInTheDocument();
      expect(screen.getByAltText(/current/i)).toBeInTheDocument();
    });
  });

  describe("the dimension check", () => {
    // Deliberately a warning, never a gate. The API DOES check dimensions now,
    // so this is the earlier, friendlier half of the same rule — it says what
    // the save would say, before the operator waits for a save.
    it("warns with the delta when the pending image is the wrong size", () => {
      renderSlot({
        file: new File(["x"], "small.png", { type: "image/png" }),
      });

      const preview = screen.getByAltText(/new/i);
      Object.defineProperty(preview, "naturalWidth", { value: 600 });
      Object.defineProperty(preview, "naturalHeight", { value: 400 });
      fireEvent.load(preview);

      // Too narrow is checked before shape, on every slot: it is the more
      // actionable of the two, and re-exporting bigger fixes both at once.
      expect(screen.getByRole("status")).toHaveTextContent(/600×400px/);
      expect(screen.getByRole("status")).toHaveTextContent(
        new RegExp(`at least ${heroField.width}px wide`),
      );
    });

    it("keeps the input enabled when the size is wrong", () => {
      renderSlot({
        file: new File(["x"], "small.png", { type: "image/png" }),
      });

      const preview = screen.getByAltText(/new/i);
      Object.defineProperty(preview, "naturalWidth", { value: 600 });
      Object.defineProperty(preview, "naturalHeight", { value: 400 });
      fireEvent.load(preview);

      expect(screen.getByLabelText(heroField.label)).not.toBeDisabled();
    });

    it("warns when a saved Sub banner is narrower than the 1216 the slot needs", () => {
      const howToEarn = QUEST_BANNER_FIELDS.find(
        (field) => field.slotKey === "sub_banner_en",
      )!;
      render(
        <MediaSlotInput
          field={howToEarn}
          currentUrl="https://cdn.example.com/sub-en.webp"
          provenance={{
            sha256: "a".repeat(64),
            original_name: "EN.webp",
            uploaded_at: "2026-08-01T00:00:00.000Z",
          }}
          file={null}
          creatingNew={false}
          disabled={false}
          onSelect={() => {}}
        />,
      );

      const saved = screen.getByAltText(`Current ${howToEarn.label}`);
      Object.defineProperty(saved, "naturalWidth", { value: 360 });
      Object.defineProperty(saved, "naturalHeight", { value: 695 });
      fireEvent.load(saved);

      expect(screen.getByRole("status")).toHaveTextContent(/360×695px/);
      expect(screen.getByRole("status")).toHaveTextContent(
        /at least 1216px wide/,
      );
    });

    /**
     * The sub banners are cards that size to their own artwork, so a taller
     * picture is a design decision rather than a mistake. Warning about it
     * would contradict the group heading, which says "any height".
     */
    it("says nothing about a taller Sub banner, because its height is free", () => {
      const howToEarn = QUEST_BANNER_FIELDS.find(
        (field) => field.slotKey === "sub_banner_en",
      )!;
      render(
        <MediaSlotInput
          field={howToEarn}
          currentUrl="https://cdn.example.com/sub-en.webp"
          provenance={undefined}
          file={null}
          creatingNew={false}
          disabled={false}
          onSelect={() => {}}
        />,
      );

      const saved = screen.getByAltText(`Current ${howToEarn.label}`);
      Object.defineProperty(saved, "naturalWidth", { value: 1216 });
      Object.defineProperty(saved, "naturalHeight", { value: 2400 });
      fireEvent.load(saved);

      expect(screen.queryByRole("status")).toBeNull();
    });

    it("warns when a Sub banner is taller than three times its width", () => {
      const howToEarn = QUEST_BANNER_FIELDS.find(
        (field) => field.slotKey === "sub_banner_en",
      )!;
      render(
        <MediaSlotInput
          field={howToEarn}
          currentUrl="https://cdn.example.com/sub-en.webp"
          provenance={undefined}
          file={null}
          creatingNew={false}
          disabled={false}
          onSelect={() => {}}
        />,
      );

      const saved = screen.getByAltText(`Current ${howToEarn.label}`);
      Object.defineProperty(saved, "naturalWidth", { value: 1216 });
      Object.defineProperty(saved, "naturalHeight", { value: 1216 * 3 + 1 });
      fireEvent.load(saved);

      expect(screen.getByRole("status")).toHaveTextContent(/too tall/i);
    });

    it("labels a flexible slot by width alone, not by an exact size", () => {
      const howToEarn = QUEST_BANNER_FIELDS.find(
        (field) => field.slotKey === "sub_banner_en",
      )!;
      render(
        <MediaSlotInput
          field={howToEarn}
          currentUrl={null}
          provenance={undefined}
          file={null}
          creatingNew
          disabled={false}
          onSelect={() => {}}
        />,
      );

      expect(screen.getByText(/1216px wide/)).toBeInTheDocument();
      expect(screen.queryByText(/1216×930px/)).toBeNull();
    });

    it("says nothing when the pending image matches the slot spec", () => {
      renderSlot({
        file: new File(["x"], "right.png", { type: "image/png" }),
      });

      const preview = screen.getByAltText(/new/i);
      Object.defineProperty(preview, "naturalWidth", {
        value: heroField.width,
      });
      Object.defineProperty(preview, "naturalHeight", {
        value: heroField.height,
      });
      fireEvent.load(preview);

      expect(screen.queryByRole("status")).not.toBeInTheDocument();
    });
  });

  describe("contracts other tests depend on", () => {
    // QuestTable.tabs.test.tsx queries both of these.
    it("keeps the aria-label and the quest-campaign id", () => {
      renderSlot({});

      const input = screen.getByLabelText(heroField.label);
      expect(input).toHaveAttribute(
        "id",
        `quest-campaign-${heroField.draftKey}`,
      );
    });

    it("marks the slot required only while creating a new campaign", () => {
      const { unmount } = renderSlot({ creatingNew: true });
      expect(screen.getByLabelText(heroField.label)).toBeRequired();
      unmount();

      renderSlot({ creatingNew: false });
      expect(screen.getByLabelText(heroField.label)).not.toBeRequired();
    });

    it("disables the input when presentation editing is not permitted", () => {
      renderSlot({ disabled: true });

      expect(screen.getByLabelText(heroField.label)).toBeDisabled();
    });
  });
});

/**
 * Banner previews size to the image, not to the slot spec.
 *
 * Every preview used to carry `aspect-ratio: width / height` from the registry
 * plus `object-cover`, which meant an image of any other shape was silently
 * cropped to fit. The section promises "uploaded artwork shows here so you can
 * check it before launch", and the dimension warning names the real pixel size
 * — so the one preview an operator has to judge it by must not be the cropped
 * version.
 */
describe("preview height", () => {
  const anyImageUrl = "https://cdn.example.com/hero.png";

  it("given a saved image > then its height is not pinned to the slot spec", () => {
    renderSlot({ currentUrl: anyImageUrl });

    const img = screen.getByAltText(`Current ${heroField.label}`);
    expect(img.style.aspectRatio).toBe("");
  });

  it("given a saved image > then it is shown whole rather than cropped to fit", () => {
    renderSlot({ currentUrl: anyImageUrl });

    const img = screen.getByAltText(`Current ${heroField.label}`);
    expect(img.className).toContain("object-contain");
    expect(img.className).not.toContain("object-cover");
  });

  it("given a pending file > then its height is not pinned to the slot spec", () => {
    renderSlot({ currentUrl: null, file: new File(["x"], "new.png") });

    const img = screen.getByAltText(`New ${heroField.label}`);
    expect(img.style.aspectRatio).toBe("");
    expect(img.className).not.toContain("object-cover");
  });

  /**
   * The two halves of the rule, stated together:
   *
   *   empty slot   -> the slot spec's shape, as a default
   *   after upload -> the image's own height
   *
   * There is no image to take a height from before one is chosen, and the
   * dashed box is deliberately shaped like the thing it will hold so four
   * missing banners stay countable at a glance.
   */
  it("given an empty slot > then the dashed placeholder holds the slot spec's exact ratio", () => {
    const { container } = renderSlot({
      currentUrl: null,
      provenance: undefined,
    });

    const placeholder = container.querySelector<HTMLElement>(
      "div[style*='aspect-ratio']",
    );
    expect(placeholder?.style.aspectRatio).toBe(
      `${heroField.width} / ${heroField.height}`,
    );
  });

  it("given a file is chosen for an empty slot > then the spec-shaped placeholder gives way to the image", () => {
    const { container } = renderSlot({
      currentUrl: null,
      provenance: undefined,
      file: new File(["x"], "new.png"),
    });

    expect(container.querySelector("div[style*='aspect-ratio']")).toBeNull();
    expect(
      screen.getByAltText(`New ${heroField.label}`).style.aspectRatio,
    ).toBe("");
  });

  it("drops unsafe javascript: and SVG data: current URLs without rendering img", () => {
    const { rerender } = renderSlot({
      currentUrl: "javascript:alert(1)",
    });
    expect(screen.queryByRole("img")).toBeNull();

    rerender(
      <MediaSlotInput
        field={heroField}
        currentUrl="data:image/svg+xml;base64,PHN2Zz4="
        provenance={undefined}
        file={null}
        creatingNew={false}
        disabled={false}
        onSelect={() => {}}
      />,
    );
    expect(screen.queryByRole("img")).toBeNull();
  });
});
