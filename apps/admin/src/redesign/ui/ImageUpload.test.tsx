// @vitest-environment happy-dom
/**
 * The ImageUpload card (#4352): the type and size rule in words, a wrong type
 * or size refused before upload, drop, and the server's refusal as it came.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ImageUpload, { type ImageType } from "./ImageUpload";

const URL_STUBS = {
  createObjectURL: () => "blob:preview/1",
  revokeObjectURL: () => {},
} as const;
const realUrlMethods = Object.keys(URL_STUBS).map(
  (key) => [key, Object.getOwnPropertyDescriptor(URL, key)] as const,
);

beforeEach(() => {
  // happy-dom has no URL.createObjectURL; a picked file's preview needs one.
  for (const [key, stub] of Object.entries(URL_STUBS)) {
    Object.defineProperty(URL, key, {
      configurable: true,
      writable: true,
      value: vi.fn(stub),
    });
  }
});

afterEach(() => {
  cleanup();
  for (const [key, real] of realUrlMethods) {
    if (real) Object.defineProperty(URL, key, real);
    else Reflect.deleteProperty(URL, key);
  }
});

// The brand logo slot: the approved board's rule (Brands.dc.html:3327) and
// the API's per-file limit (media-folders.config.ts:77).
const TYPES: readonly ImageType[] = ["image/webp", "image/png", "image/jpeg"];
const TEN_MB = 10 * 1024 * 1024;
const RULE = "WebP, PNG or JPG, up to 10 MB. Square, at least 144 × 144 px.";

function image(name: string, type: string, size = 2048): File {
  const file = new File(["x"], name, { type });
  Object.defineProperty(file, "size", { value: size });
  return file;
}

function Slot({
  onFile = () => {},
  serverError = null,
}: {
  onFile?: (file: File) => void;
  serverError?: string | null;
}) {
  const [file, setFile] = useState<File | null>(null);
  return (
    <ImageUpload
      label="Square logo"
      types={TYPES}
      maxBytes={TEN_MB}
      hint="Square, at least 144 × 144 px."
      file={file}
      onFile={(picked) => {
        onFile(picked);
        setFile(picked);
      }}
      serverError={serverError}
    />
  );
}

function pick(file: File) {
  fireEvent.change(screen.getByLabelText("Square logo"), {
    target: { files: [file] },
  });
}

describe("ImageUpload", () => {
  it("states the type and size rule in words, and the button and the file box carry it", () => {
    render(<Slot />);
    expect(screen.getByText(RULE)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Choose file for square logo" }),
    ).toHaveAccessibleDescription(RULE);
    expect(screen.getByLabelText("Square logo")).toHaveAttribute(
      "accept",
      "image/webp,image/png,image/jpeg",
    );
    expect(
      screen.getByText("Drop an image here, or choose a file"),
    ).toBeTruthy();
  });

  it("refuses a wrong type before upload and says what is allowed", () => {
    const onFile = vi.fn();
    render(<Slot onFile={onFile} />);
    pick(image("logo.heic", "image/heic"));
    expect(onFile).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe(
      '"logo.heic" is not WebP, PNG or JPG. Choose a WebP, PNG or JPG image.',
    );
  });

  it("refuses a file over the limit before upload and says the limit", () => {
    const onFile = vi.fn();
    render(<Slot onFile={onFile} />);
    pick(image("logo.png", "image/png", 12.5 * 1024 * 1024));
    expect(onFile).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe(
      '"logo.png" is 12.5 MB. Choose an image up to 10 MB.',
    );
  });

  it("rounds a size up, so a file one byte over the limit reads 10.1 MB, not 10.0", () => {
    render(<Slot />);
    pick(image("logo.png", "image/png", TEN_MB + 1));
    expect(screen.getByRole("alert").textContent).toBe(
      '"logo.png" is 10.1 MB. Choose an image up to 10 MB.',
    );
  });

  it("takes a file of exactly the limit", () => {
    const onFile = vi.fn();
    render(<Slot onFile={onFile} />);
    const file = image("logo.webp", "image/webp", TEN_MB);
    pick(file);
    expect(onFile).toHaveBeenCalledWith(file);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a good file > its name, that it is not saved yet, and Replace", () => {
    render(<Slot />);
    pick(image("shopee-th-square.webp", "image/webp", 25 * 1024));
    expect(screen.getByText("shopee-th-square.webp")).toBeTruthy();
    expect(screen.getByText("25 KB · Not saved yet")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Replace square logo" }),
    ).toBeTruthy();
  });

  it("a good file after a refused one clears the refusal", () => {
    render(<Slot />);
    pick(image("logo.heic", "image/heic"));
    expect(screen.getByRole("alert")).toBeTruthy();
    pick(image("logo.png", "image/png"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a drop goes through the same rules", () => {
    const onFile = vi.fn();
    render(<Slot onFile={onFile} />);
    const box = screen
      .getByText("Drop an image here, or choose a file")
      .closest("div") as HTMLElement;
    expect(fireEvent.dragOver(box)).toBe(false);
    fireEvent.drop(box, {
      dataTransfer: { files: [image("bubble.gif", "image/gif")] },
    });
    expect(onFile).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain(
      "is not WebP, PNG or JPG",
    );
    const good = image("logo.png", "image/png");
    fireEvent.drop(box, { dataTransfer: { files: [good] } });
    expect(onFile).toHaveBeenCalledWith(good);
  });

  it("shows the server's refusal as it came", () => {
    const refusal = "Brand logo must be square (1:1); received 300x200";
    render(<Slot serverError={refusal} />);
    expect(screen.getByRole("alert").textContent).toBe(refusal);
  });

  it("a saved image shows its name and line; read only has no button", () => {
    render(
      <ImageUpload
        label="Cover (optional)"
        types={TYPES}
        maxBytes={TEN_MB}
        file={null}
        current={{
          src: "https://media.example.com/brand-banners/shopee-th-cover.webp",
          name: "shopee-th-cover.webp",
          meta: "2,000 × 683 px · 14 KB · 22/10/2026",
        }}
        onFile={() => {}}
        disabled
      />,
    );
    expect(screen.getByText("shopee-th-cover.webp")).toBeTruthy();
    expect(
      screen.getByText("2,000 × 683 px · 14 KB · 22/10/2026"),
    ).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByLabelText("Cover (optional)")).toBeDisabled();
  });

  it("words a smaller limit the way the server does", () => {
    render(
      <ImageUpload
        label="Animated bubble"
        types={["image/gif", "image/webp"]}
        maxBytes={300 * 1024}
        file={null}
        onFile={() => {}}
      />,
    );
    expect(screen.getByText("GIF or WebP, up to 300 KB.")).toBeTruthy();
  });

  it("drops unsafe javascript: current image src without rendering img", () => {
    const { container } = render(
      <ImageUpload
        label="Square logo"
        types={TYPES}
        maxBytes={TEN_MB}
        file={null}
        current={{ src: "javascript:alert(1)", name: "bad.png", meta: "" }}
        onFile={() => {}}
      />,
    );
    expect(container.querySelector("img")).toBeNull();
  });
});
