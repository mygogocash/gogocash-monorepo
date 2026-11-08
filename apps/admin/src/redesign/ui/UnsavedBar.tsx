import Button from "./Button";
import { useStickyBar } from "./stickyBar";

export type UnsavedBarProps = {
  /** How many values differ from the saved ones. 0 draws nothing. */
  changes: number;
  /** What the save writes, after "Save": "top brands" reads "Save top brands for Thailand". */
  saveWhat: string;
  /** The country the save writes to: "Thailand". Leave it out for a setting with no country. */
  country?: string;
  onSave: () => void;
  /** Puts every value back to the saved one. The page owns the values. */
  onDiscard: () => void;
  /** The save is running: both buttons are off and Save reads "Saving…". */
  saving?: boolean;
};

/**
 * The UnsavedBar card: a dark bar at the bottom of the page's content column
 * while there are unsaved changes, with the count, Discard, and a save that
 * says what it writes and for which country. It sticks 16px above the bottom
 * of the window while the page scrolls, and above the frame's phone dock
 * below 768px (`--admin-dock-height`, #5707).
 */
export default function UnsavedBar({
  changes,
  saveWhat,
  country,
  onSave,
  onDiscard,
  saving = false,
}: UnsavedBarProps) {
  const barRef = useStickyBar();
  if (changes <= 0) return null;
  const count =
    changes === 1 ? "1 unsaved change" : `${changes} unsaved changes`;
  // Below 768px the bar is one row: the button reads "Save" and the rest of
  // its name stays for screen readers, so the label in its name still holds.
  const saveRest = country ? ` ${saveWhat} for ${country}` : ` ${saveWhat}`;
  return (
    <section
      ref={barRef}
      aria-label="Unsaved changes"
      className="rounded-ggc-xl bg-ggc-ink font-ggc sticky bottom-[calc(var(--admin-dock-height,0px)+1rem)] z-30 flex flex-wrap items-center gap-3 px-4 py-3 max-md:flex-nowrap max-md:gap-2"
    >
      <p className="text-ggc-body text-ggc-on-accent m-0 flex-auto font-medium tabular-nums max-md:min-w-0 max-md:truncate">
        {count}
      </p>
      <Button variant="secondary" disabled={saving} onClick={onDiscard}>
        Discard
      </Button>
      <Button disabled={saving} onClick={onSave}>
        {saving ? (
          "Saving…"
        ) : (
          <>
            Save
            <span className="max-md:sr-only">{saveRest}</span>
          </>
        )}
      </Button>
    </section>
  );
}
