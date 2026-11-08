"use client";

import { useDocumentTitle } from "../frame/documentTitle";
import { FrameIcon, type FrameIconName } from "../frame/frameIcons";
import { ButtonLink } from "../ui/Button";

type Props = {
  /** The 20px line icon in the tile: `lock` on 1A, `search` on 2A. */
  icon: FrameIconName;
  /** The page's one H1. */
  title: string;
  /** One sentence per line, in `ink-muted`. */
  lines: readonly string[];
};

/**
 * The shape both boards of page 82 share: a neutral 40px icon tile, the page's
 * one H1, its sentences, and the 36px way back to Platform dashboard. It sits
 * in the frame's content column, so the rail and the search stay beside it.
 */
export default function ErrorState({ icon, title, lines }: Props) {
  useDocumentTitle(title);
  return (
    <div className="font-ggc flex min-h-[60vh] flex-col items-center justify-center gap-2 text-center">
      <span
        aria-hidden="true"
        className="rounded-ggc-lg bg-ggc-subtle text-ggc-ink-muted mb-2 flex h-10 w-10 items-center justify-center"
      >
        <FrameIcon name={icon} size={20} />
      </span>
      <h1 className="text-ggc-page-title text-ggc-ink m-0 font-bold">
        {title}
      </h1>
      {lines.map((line) => (
        <p
          key={line}
          className="text-ggc-body text-ggc-ink-muted m-0 max-w-[480px]"
        >
          {line}
        </p>
      ))}
      <ButtonLink href="/dashboard" variant="primary" className="mt-4">
        Back to dashboard
      </ButtonLink>
    </div>
  );
}
