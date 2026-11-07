import Button from "./Button";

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
  if (changes <= 0) return null;
  const count =
    changes === 1 ? "1 unsaved change" : `${changes} unsaved changes`;
  const saveLabel = country
    ? `Save ${saveWhat} for ${country}`
    : `Save ${saveWhat}`;
  return (
    <section
      aria-label="Unsaved changes"
      className="rounded-ggc-xl bg-ggc-ink font-ggc sticky bottom-[calc(var(--admin-dock-height,0px)+1rem)] z-30 flex flex-wrap items-center gap-3 px-4 py-3"
    >
      <p className="text-ggc-body text-ggc-on-accent m-0 flex-auto font-medium tabular-nums">
        {count}
      </p>
      <Button variant="secondary" disabled={saving} onClick={onDiscard}>
        Discard
      </Button>
      <Button disabled={saving} onClick={onSave}>
        {saving ? "Saving…" : saveLabel}
      </Button>
    </section>
  );
}
