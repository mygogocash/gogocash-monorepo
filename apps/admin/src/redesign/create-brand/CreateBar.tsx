import Button from "../ui/Button";
import { useStickyBar } from "../ui/stickyBar";

/**
 * Create brand's bottom bar (boards 4B to 4F): one action at a time, with a
 * title and a line that say what it does or what is missing, and Cancel. The
 * kit's UnsavedBar counts changes and saves; this bar confirms a step, so it
 * is drawn here from the same tokens. The title is announced.
 *
 * Below 768px the title and line keep a whole row and are never cut: the
 * title is the only visible reason the action is off. Cancel and the action
 * share the next row when they fit; a long "Add to <brand>" takes a row of its
 * own. On any width the action is never wider than the bar: a label longer
 * than that ends in an ellipsis, and its whole name stays the button's name
 * and tooltip (review r1 M2).
 *
 * The bar shows for the whole flow, so it leaves the phone dock in place
 * (review r1 L4); the save bars hide it only while there is something to save.
 */
export default function CreateBar({
  title,
  line,
  action,
  disabled,
  busy,
  onAction,
  onCancel,
}: {
  title: string;
  line: string;
  action: string;
  disabled: boolean;
  busy: boolean;
  onAction: () => void;
  onCancel: () => void;
}) {
  const barRef = useStickyBar({ hidesDock: false });
  const actionLabel = busy ? "Saving…" : action;
  return (
    <section
      ref={barRef}
      aria-label="Next step"
      className="rounded-ggc-xl bg-ggc-ink font-ggc sticky bottom-[calc(var(--admin-dock-height,0px)+1rem)] z-30 flex flex-wrap items-center gap-3 px-4 py-3 max-md:justify-end max-md:gap-2"
    >
      <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-0.5 max-md:basis-full">
        {/* Review L9: only the state is announced; the line repeats what the
            admin types (the brand name), which would be read per keystroke. */}
        <p
          aria-live="polite"
          aria-atomic="true"
          className="text-ggc-body text-ggc-on-accent m-0 font-bold"
        >
          {title}
        </p>
        <p className="text-ggc-caption text-ggc-on-accent m-0">{line}</p>
      </div>
      <Button variant="secondary" disabled={busy} onClick={onCancel}>
        Cancel
      </Button>
      <Button
        disabled={disabled || busy}
        onClick={onAction}
        title={actionLabel}
        className="max-w-full"
      >
        <span className="truncate">{actionLabel}</span>
      </Button>
    </section>
  );
}
