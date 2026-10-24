import { countryLabel } from "@/components/brand/brandPageDisplay";
import type { BrandProgramme, ProgrammeState } from "@/types/brandPages";

import type { StatusName } from "../../ui/statusTones";

/**
 * A program's pill and the reason under it (owner, 22 Oct 2026): Live,
 * Waiting for review, Paused, or Inactive with why. The API has no date for
 * "Applied" or "Since" yet, so those lines are left out.
 */
export function programStatus(state: ProgrammeState): {
  pill: StatusName;
  sub?: string;
} {
  switch (state) {
    case "live":
      return { pill: "Live" };
    case "pending_review":
      return { pill: "Waiting for review" };
    case "hidden_by_partner":
      return { pill: "Paused" };
    case "cashback_not_allowed":
      return { pill: "Inactive", sub: "Cashback not allowed" };
    case "rejected":
      return { pill: "Inactive", sub: "Not approved by the partner" };
    case "inactive":
      return { pill: "Inactive", sub: "Switched off" };
  }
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
export function sortPrograms(
  programs: readonly BrandProgramme[],
): BrandProgramme[] {
  return [...programs].sort(
    (a, b) =>
      Number(b.is_main) - Number(a.is_main) ||
      RANK[a.state] - RANK[b.state] ||
      (b.highest_rate ?? -1) - (a.highest_rate ?? -1) ||
      a.name.localeCompare(b.name),
  );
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
