"use client";

import ErrorLine from "../ui/ErrorLine";
import { NothingWrittenError } from "./adminUsersModel";

/**
 * What a write or a read on this page failed with. `error` is as the client
 * rejected it (or this page's own `NothingWrittenError`); `about` names the
 * action in a sentence, read first inside the line's alert.
 */
export type PageFailure = { error: unknown; about: string };

/**
 * One failure line for every surface of the page: the invite and countries
 * panels, the role and confirm dialogs, and the top of the page. The kit's
 * `ErrorLine` stays mounted whether or not there is a failure (its status
 * region must be there before a wait arrives), and takes the error object as
 * it came, never a copy.
 *
 * A failure this page raises itself, before anything is sent, keeps its own
 * words, since the kit would call a write that never left the page "maybe
 * saved". When a failed read stopped that write (`cause`), the kit also says
 * why it could not load, and the page's words are read inside its alert.
 */
export function FailureLine({
  failure,
  onCheck,
  onReload,
}: {
  failure: PageFailure | null;
  /** No answer: read the list again to see whether the write landed. */
  onCheck?: () => void;
  /** A conflict: read the list again to see what changed. */
  onReload?: () => void;
}) {
  const error = failure?.error ?? null;
  const own = error instanceof NothingWrittenError ? error : null;
  const cause = own?.cause ?? null;
  const ownWords = own ? own.message : null;
  return (
    <>
      {ownWords !== null ? (
        <p
          role={cause === null ? "alert" : undefined}
          aria-hidden={cause === null ? undefined : true}
          className="text-ggc-body text-ggc-danger m-0"
        >
          {ownWords}
        </p>
      ) : null}
      <ErrorLine
        error={own ? cause : error}
        op={own ? "read" : "write"}
        about={own ? (ownWords ?? undefined) : failure?.about}
        onCheck={onCheck}
        onReload={onReload}
      />
    </>
  );
}
