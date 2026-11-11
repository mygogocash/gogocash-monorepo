"use client";

import { useId, useState } from "react";

import PageContainer from "../ui/PageContainer";
import { DrillHeader, FORM_CONTROL } from "./MemberDrill";
import type { MemberLinks } from "./memberLinks";
import type { MemberChip } from "./memberModel";

// design-ok: #F3C2AE and #FFFBF9 are the board's danger line and fill; dark
// mixes the danger ink into the dark fill for the line (#5705).
const CARD =
  "rounded-ggc-xl flex flex-col gap-3 border border-[#F3C2AE] dark:border-[color-mix(in_srgb,var(--color-ggc-danger)_60%,var(--color-ggc-danger-soft))] bg-[#FFFBF9] dark:bg-ggc-danger-soft px-5 py-[18px]";
// control-ok: the board's 36px delete button, bold, in its resting grey.
const DELETE =
  "rounded-ggc-md bg-ggc-line text-ggc-ink-faint font-ggc text-ggc-body h-9 self-start border-0 px-4 font-bold";

/**
 * Board 9A, "Delete personal data" (MemberC, delete view). Drawn as the board
 * has it; nothing on the server deletes a member's data yet, so the button
 * keeps its resting look and cannot be pressed.
 */
export default function MemberDeletePage({
  heading,
  chip,
  links,
  deleted,
}: {
  heading: string;
  chip: MemberChip;
  links: MemberLinks;
  deleted: boolean;
}) {
  const confirmId = useId();
  const [typed, setTyped] = useState("");
  return (
    <PageContainer width="reading" gap="tight">
      <DrillHeader
        backHref={links.hub}
        backLabel={heading}
        title="Delete personal data"
        chip={chip}
        danger
      />
      <section className={CARD}>
        <h2 className="text-ggc-card-title text-ggc-danger m-0 font-bold">
          Delete this member&apos;s personal data
        </h2>
        {deleted ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            This member&apos;s personal data has already been removed.
          </p>
        ) : (
          <>
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              Permanently removes this member&apos;s personal data and activity
              from the admin view. This can&apos;t be undone.
            </p>
            <ul className="text-ggc-body text-ggc-ink m-0 flex list-disc flex-col gap-1 pl-5">
              <li>Profile contacts, wallet and login history</li>
              <li>Conversion and withdrawal rows shown on this page</li>
              <li>Tracking link rows for this member</li>
            </ul>
            <div className="flex max-w-80 flex-col gap-1.5">
              <label
                htmlFor={confirmId}
                className="text-ggc-body text-ggc-ink font-medium"
              >
                Type DELETE to confirm
              </label>
              <input
                id={confirmId}
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
                className={`${FORM_CONTROL} px-3`}
              />
            </div>
            <button type="button" disabled className={DELETE}>
              Delete personal data
            </button>
          </>
        )}
      </section>
    </PageContainer>
  );
}
