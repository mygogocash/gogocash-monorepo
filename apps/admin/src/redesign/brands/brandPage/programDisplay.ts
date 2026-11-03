import { countryLabel } from "@/components/brand/brandPageDisplay";
import { formatDate } from "@/lib/dateFormat";
import { maxCapCurrency } from "@/lib/offerMaxCap";
import type { BrandProgramme, ProgrammeState } from "@/types/brandPages";

import { formatMoney } from "../../format";
import type { StatusName } from "../../ui/statusTones";

/**
 * A program's pill and the reason under it (owner, 22 Oct 2026): Live,
 * Waiting for review, Paused, or Inactive with why. #3980 — Waiting shows
 * "Applied (date)" and Paused shows "Since (date)" when the API sent one.
 */
export function programStatus(
  state: ProgrammeState,
  stateAt?: string | null,
): {
  pill: StatusName;
  sub?: string;
} {
  const day = stateAt ? formatDate(stateAt, "") : "";
  switch (state) {
    case "live":
      return { pill: "Live" };
    case "pending_review":
      return {
        pill: "Waiting for review",
        sub: day ? `Applied ${day}` : undefined,
      };
    case "hidden_by_partner":
      return {
        pill: "Paused",
        sub: day ? `Since ${day}` : undefined,
      };
    case "cashback_not_allowed":
      return { pill: "Inactive", sub: "Cashback not allowed" };
    case "rejected":
      return { pill: "Inactive", sub: "Not approved by the partner" };
    case "inactive":
      return { pill: "Inactive", sub: "Switched off" };
    default: {
      const _exhaustive: never = state;
      throw new Error(`Unhandled programme state: ${String(_exhaustive)}`);
    }
  }
}

/** Approval column: total days, with "N to confirm · M to pay" under when known. */
export function programApprovalSub(
  program: BrandProgramme,
): string | undefined {
  if (program.approval_is_default) return "Default period";
  if (
    program.flow_type === "two_step" ||
    program.tracking_days == null ||
    program.confirm_days == null
  ) {
    return undefined;
  }
  return `${program.tracking_days} to confirm · ${program.confirm_days} to pay`;
}

/**
 * Cap under the rate: "Max 500.00 THB" or "No max cap". The cap is in the
 * currency the payout counts it in, USD on a non-THB program (#2849, #4365),
 * never the program's own currency. Cut to 2 decimals, never rounded
 * (#3106), as on the program page.
 */
export function programMaxCapLabel(
  program: BrandProgramme,
): string | undefined {
  if (program.max_cap == null) {
    return program.highest_rate == null ? undefined : "No max cap";
  }
  return `Max ${formatMoney(program.max_cap, maxCapCurrency(program.currency))}`;
}

/** The board's order: Live, Inactive, Paused, Waiting for review. */
const RANK: Record<ProgrammeState, number> = {
  live: 0,
  inactive: 1,
  cashback_not_allowed: 1,
  rejected: 1,
  hidden_by_partner: 2,
  pending_review: 3,
};

/** The main link first, then by status, then the highest rate, then A to Z. */
function sortPrograms(programs: readonly BrandProgramme[]): BrandProgramme[] {
  return [...programs].sort(
    (a, b) =>
      Number(b.is_main) - Number(a.is_main) ||
      RANK[a.state] - RANK[b.state] ||
      (b.highest_rate ?? -1) - (a.highest_rate ?? -1) ||
      a.name.localeCompare(b.name),
  );
}

/**
 * #4537: a place in a country's order, as the drawing says it: Primary, 2nd,
 * 3rd, 4th … 11th, 21st (the API's `placeWord`).
 */
export function placeWord(place: number): string {
  if (place === 0) return "Primary";
  const n = place + 1;
  const lastTwo = n % 100;
  if (lastTwo >= 11 && lastTwo <= 13) return `${n}th`;
  const suffix = ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[
    n % 10
  ];
  return `${n}${suffix ?? "th"}`;
}

/**
 * #4537: a country tab's programs in their order (Primary first) when the API
 * sent each place; otherwise the board's order above.
 */
export function programsInOrder(
  programs: readonly BrandProgramme[],
): BrandProgramme[] {
  if (programs.length && programs.every((p) => typeof p.place === "number")) {
    return [...programs].sort(
      (a, b) => (a.place as number) - (b.place as number),
    );
  }
  return sortPrograms(programs);
}

export type ProgramCounts = {
  live: number;
  waiting: number;
  paused: number;
  inactive: number;
};

export function programCounts(
  programs: readonly BrandProgramme[],
): ProgramCounts {
  const counts = { live: 0, waiting: 0, paused: 0, inactive: 0 };
  for (const p of programs) {
    if (p.state === "live") counts.live += 1;
    else if (p.state === "pending_review") counts.waiting += 1;
    else if (p.state === "hidden_by_partner") counts.paused += 1;
    else counts.inactive += 1;
  }
  return counts;
}

/** "Thailand", "Thailand and Singapore", "Thailand, Singapore and Malaysia". */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function countryNames(codes: readonly string[]): string[] {
  return codes.map((code) => countryLabel(code));
}

/** Where a program works: "Worldwide" or its countries by name. */
export function programCountries(program: BrandProgramme): string {
  if (program.is_worldwide) return "Worldwide";
  return countryNames(program.countries).join(", ") || "—";
}
