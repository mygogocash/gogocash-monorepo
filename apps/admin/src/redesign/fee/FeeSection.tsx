import { useId, type ReactNode } from "react";

import Button from "../ui/Button";

type Props = {
  title: string;
  /** One line under the title: what the section does, or what saving does. */
  description: string;
  /** Shows Edit; false for an admin who can only view. */
  canEdit: boolean;
  editing: boolean;
  onEdit: () => void;
  /** Why Edit is off while another section is open. */
  editBlockedReason?: string;
  children: ReactNode;
};

/**
 * One Fee structure section: a bordered block with its title, a one-line
 * description and its own Edit, which opens only this section (Cancel and
 * Save live in the section's own footer). While another section is open, Edit
 * stays off so an unsaved change is never thrown away by a click elsewhere.
 */
export default function FeeSection({
  title,
  description,
  canEdit,
  editing,
  onEdit,
  editBlockedReason,
  children,
}: Props) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className={`rounded-ggc-xl bg-ggc-surface flex flex-col gap-4 border px-5 py-5 ${
        editing ? "border-ggc-accent" : "border-ggc-line"
      }`}
    >
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-0.5">
          <h2
            id={headingId}
            className="text-ggc-section-title text-ggc-ink m-0 font-bold"
          >
            {title}
          </h2>
          <p className="text-ggc-body text-ggc-ink-muted m-0">{description}</p>
        </div>
        {canEdit && !editing ? (
          <Button
            variant="secondary"
            size="header"
            icon="sliders"
            onClick={onEdit}
            disabled={Boolean(editBlockedReason)}
            title={editBlockedReason}
            aria-label={`Edit ${title.toLowerCase()}`}
          >
            Edit
          </Button>
        ) : null}
      </div>
      {children}
    </section>
  );
}
