import Badge from "@/components/ui/badge/Badge";
import type { ProgrammeState } from "@/types/brandPages";

import { programmeStateLabel } from "./brandPageDisplay";

const COLOR: Record<ProgrammeState, "success" | "light" | "error" | "warning"> =
  {
    live: "success",
    inactive: "light",
    hidden_by_partner: "error",
    pending_review: "warning",
    rejected: "error",
    cashback_not_allowed: "error",
  };

export default function ProgrammeStateTag({
  state,
}: {
  state: ProgrammeState;
}) {
  return (
    <Badge size="sm" color={COLOR[state]}>
      {programmeStateLabel(state)}
    </Badge>
  );
}
