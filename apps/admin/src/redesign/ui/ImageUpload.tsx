"use client";

import {
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";

import { useObjectUrl } from "@/hooks/useObjectUrl";
import { safeMediaSrc } from "@/lib/securityPrimitives";

import Button from "./Button";

/** The image types an admin upload slot can take. */
export type ImageType = "image/webp" | "image/png" | "image/jpeg" | "image/gif";

export type ImageUploadProps = {
  /** Above the box, in sentence case: "Square logo". It also names the button: "Choose file for square logo". */
  label: string;
  /** The types this slot takes, in the order the rule lists them (see the card's table). */
  types: readonly ImageType[];
  /** The server's per-file limit for this slot, in bytes (see the card's table). Never guess it. */
  maxBytes: number;
  /** One more rule the server checks, after the rule line: "Square, at least 144 × 144 px." */
  hint?: string;
  /** The saved image. `meta` is one caption line: "1,024 × 1,024 px · 25 KB · 22/10/2026". */
  current?: { src: string; name: string; meta?: string } | null;
  /** The picked file, not saved yet. The page holds it and uploads it. */
  file: File | null;
  /** Called with a file that passed the type and size rules. */
  onFile: (file: File) => void;
  /** The server's refusal of the last upload, shown as it came: `getApiErrorMessage(error)`. */
  serverError?: string | null;
  /** Read only: no button and no drop. */
  disabled?: boolean;
};

const TYPE_WORDS: Record<ImageType, string> = {
  "image/webp": "WebP",
  "image/png": "PNG",
  "image/jpeg": "JPG",
  "image/gif": "GIF",
};

// The API counts 1 MB as 1,048,576 bytes (r2-object-storage.service.ts:219).
const KB = 1024;
const MB = 1024 * 1024;

/** "WebP, PNG or JPG". */
function typeList(types: readonly ImageType[]): string {
  const words = types.map((type) => TYPE_WORDS[type]);
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}`;
}

/** A limit as the server words it: "10 MB", "300 KB". */
function limitWords(bytes: number): string {
  if (bytes >= MB && bytes % MB === 0) return `${bytes / MB} MB`;
  if (bytes >= KB && bytes % KB === 0) {
    return `${(bytes / KB).toLocaleString("en-US")} KB`;
  }
  return `${bytes.toLocaleString("en-US")} bytes`;
}

/** A picked file's size: "12.5 MB", "25 KB". The MB figure rounds up to a tenth. */
function sizeWords(bytes: number): string {
  if (bytes >= MB) {
    return `${(Math.ceil((bytes / MB) * 10) / 10).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.ceil(bytes / KB)).toLocaleString("en-US")} KB`;
}

/**
 * The ImageUpload card: a labelled box with a preview, the file's name, and
 * Choose file (or Replace). The type and size rule is always written under
 * it and is checked before anything is uploaded; a refused file is named
 * with the rule. The server's refusal of an upload is shown as it came.
 */
export default function ImageUpload({
  label,
  types,
  maxBytes,
  hint,
  current,
  file,
  onFile,
  serverError,
  disabled = false,
}: ImageUploadProps) {
  const inputId = useId();
  const ruleId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const previewUrl = useObjectUrl(file);

  const allowed = typeList(types);
  const rule = `${allowed}, up to ${limitWords(maxBytes)}.`;

  function take(picked: File | undefined) {
    if (!picked) return;
    if (!(types as readonly string[]).includes(picked.type)) {
      setRefusal(
        `"${picked.name}" is not ${allowed}. Choose a ${allowed} image.`,
      );
      return;
    }
    if (picked.size > maxBytes) {
      setRefusal(
        `"${picked.name}" is ${sizeWords(picked.size)}. Choose an image up to ${limitWords(maxBytes)}.`,
      );
      return;
    }
    setRefusal(null);
    onFile(picked);
  }

  function onChange(event: ChangeEvent<HTMLInputElement>) {
    take(event.target.files?.[0]);
    event.target.value = "";
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    take(event.dataTransfer?.files?.[0]);
  }

  const has = Boolean(file || current);
  const name = file
    ? file.name
    : current
      ? current.name
      : "Drop an image here, or choose a file";
  const meta = file
    ? `${sizeWords(file.size)} · Not saved yet`
    : (current?.meta ?? "");
  const src = previewUrl ?? current?.src ?? null;
  const lower = label.toLowerCase();

  return (
    <div className="font-ggc flex min-w-0 flex-col gap-1.5">
      <label
        htmlFor={inputId}
        className="text-ggc-body text-ggc-ink font-medium"
      >
        {label}
      </label>
      <div
        onDragOver={disabled ? undefined : (event) => event.preventDefault()}
        onDrop={disabled ? undefined : onDrop}
        className={`rounded-ggc-lg border-ggc-line-strong bg-ggc-surface flex flex-wrap items-center gap-3 border p-3 ${
          has ? "border-solid" : "border-dashed"
        }`}
      >
        <span
          aria-hidden="true"
          className="rounded-ggc-lg border-ggc-line bg-ggc-subtle flex size-[72px] shrink-0 items-center justify-center overflow-hidden border"
        >
          {(() => {
            const safeSrc = safeMediaSrc(src);
            return safeSrc ? (
              // eslint-disable-next-line @next/next/no-img-element -- a local preview or an uploaded asset, not an optimisable image
              <img
                src={safeSrc}
                alt=""
                className="h-full w-full object-cover"
              />
            ) : null;
          })()}
        </span>
        <span className="flex min-w-0 flex-[1_1_160px] flex-col gap-0.5">
          <span className="text-ggc-body text-ggc-ink font-medium [overflow-wrap:anywhere]">
            {name}
          </span>
          {meta ? (
            <span className="text-ggc-caption text-ggc-ink-faint tabular-nums">
              {meta}
            </span>
          ) : null}
        </span>
        {disabled ? null : (
          <Button
            variant="secondary"
            aria-label={has ? `Replace ${lower}` : `Choose file for ${lower}`}
            aria-describedby={ruleId}
            onClick={() => inputRef.current?.click()}
          >
            {has ? "Replace" : "Choose file"}
          </Button>
        )}
        <input
          ref={inputRef}
          id={inputId}
          type="file"
          accept={types.join(",")}
          disabled={disabled}
          tabIndex={-1}
          aria-describedby={ruleId}
          className="sr-only"
          onChange={onChange}
        />
      </div>
      <p id={ruleId} className="text-ggc-caption text-ggc-ink-faint m-0">
        {hint ? `${rule} ${hint}` : rule}
      </p>
      {refusal ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {refusal}
        </p>
      ) : null}
      {serverError ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {serverError}
        </p>
      ) : null}
    </div>
  );
}
