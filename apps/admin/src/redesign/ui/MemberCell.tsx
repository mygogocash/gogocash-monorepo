import IdCopy from "./IdCopy";

type Props = {
  /**
   * The username (D3 / #3667), shown in bold above the user ID. Null or blank
   * means the cell shows the user ID alone.
   */
  name: string | null | undefined;
  /** The user ID, 24 hex characters. */
  id: string;
};

/**
 * The MemberCell card (#4350 kit): the username (D3) in `body-strong`, the
 * user ID under it in `id` with its copy button ("Copy user ID of <name>").
 * With no username, only the ID line and "Copy user ID". Fits the 204px
 * Member column; the ID line never wraps.
 */
export default function MemberCell({ name, id }: Props) {
  const display = typeof name === "string" ? name.trim() : "";
  if (!display) {
    return <IdCopy id={id} copyLabel="Copy user ID" />;
  }
  return (
    <span className="flex min-w-0 flex-col items-start gap-0.5">
      {/* Capped at the cell, so a long username breaks inside it (#5707). */}
      {/* data-personal: "Copy for AI" removes it from the report (#5710 E3). */}
      <span
        data-personal=""
        className="text-ggc-body text-ggc-ink max-w-full font-bold break-words"
      >
        {display}
      </span>
      <IdCopy id={id} copyLabel={`Copy user ID of ${display}`} />
    </span>
  );
}
