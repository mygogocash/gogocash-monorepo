import IdCopy from "./IdCopy";

type Props = {
  /** The member's full name, never a username. */
  name: string;
  /** The user ID, 24 hex characters. */
  id: string;
};

/**
 * The MemberCell card: the full name in `body-strong`, the user ID under it in
 * `id` with its copy button, "Copy user ID of <name>". Fits the 204px Member
 * column; the ID line never wraps.
 */
export default function MemberCell({ name, id }: Props) {
  return (
    <span className="flex min-w-0 flex-col items-start gap-0.5">
      <span className="text-ggc-body text-ggc-ink font-bold [overflow-wrap:anywhere]">
        {name}
      </span>
      <IdCopy id={id} copyLabel={`Copy user ID of ${name}`} />
    </span>
  );
}
