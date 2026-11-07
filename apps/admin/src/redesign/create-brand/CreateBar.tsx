import Button from "../ui/Button";
import { useStickyBar } from "../ui/stickyBar";

/**
 * Create brand's bottom bar (boards 4B to 4F): one action at a time, with a
 * title and a line that say what it does or what is missing, and Cancel. The
 * kit's UnsavedBar counts changes and saves; this bar confirms a step, so it
 * is drawn here from the same tokens. The title is announced.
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
  const barRef = useStickyBar();
  return (
    <section
      ref={barRef}
      aria-label="Next step"
      className="rounded-ggc-xl bg-ggc-ink font-ggc sticky bottom-[calc(var(--admin-dock-height,0px)+1rem)] z-30 flex flex-wrap items-center gap-3 px-4 py-3 max-md:flex-nowrap max-md:gap-2"
    >
      <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-0.5 max-md:flex-[1_1_0%]">
        {/* Review L9: only the state is announced; the line repeats what the
            admin types (the brand name), which would be read per keystroke. */}
        <p
          aria-live="polite"
          aria-atomic="true"
          className="text-ggc-body text-ggc-on-accent m-0 font-bold max-md:truncate"
        >
          {title}
        </p>
        <p
          title={line}
          className="text-ggc-caption text-ggc-on-accent m-0 max-md:truncate"
        >
          {line}
        </p>
      </div>
      <Button variant="secondary" disabled={busy} onClick={onCancel}>
        Cancel
      </Button>
      <Button disabled={disabled || busy} onClick={onAction}>
        {busy ? "Saving…" : action}
      </Button>
    </section>
  );
}
