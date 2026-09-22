"use client";

import { FormSectionJumpNav } from "@/components/form/FormSectionJumpNav";

/**
 * What this screen lets an operator change, and what it only reports.
 *
 * Lifted wholesale from the offer-edit screen, which solved this same problem
 * first: a long page mixing settings with facts, where the operator could not
 * tell which was which. Two devices do the work — a green/grey legend naming
 * the two kinds of block, and a jump list so the page can be navigated rather
 * than scrolled.
 *
 * The confusion this exists to end: the pause switch on this page and the
 * switch that starts the programme are not the same control, and nothing on
 * screen said so.
 */

/**
 * Clears the sticky top bar when a jump link lands. Without it the section's
 * own heading arrives underneath the header and the operator sees the middle
 * of a card with no title. Same value the offer form uses.
 */
export const REFERRAL_SECTION_SCROLL_CLASS = "scroll-mt-24";

/** The page's sections, in the order they appear. Local: only the nav uses it. */
const REFERRAL_SECTIONS = [
  { id: "referral-section-reward", label: "Inviter reward" },
  { id: "referral-section-period", label: "Special bonus period" },
  { id: "referral-section-performance", label: "Performance" },
  { id: "referral-section-list", label: "Referrals" },
] as const;

export default function ReferralProgrammeGuide() {
  return (
    <section className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
      <div className="flex flex-col gap-4">
        <div className="min-w-0">
          <h2 className="text-head-md font-semibold text-gray-900 dark:text-white">
            Referral programme
          </h2>
          <p className="text-head-md-desc mt-1 max-w-2xl text-gray-600 dark:text-gray-400">
            The everyday reward, any short period that overrides it, and how
            both are performing.
          </p>
        </div>

        <FormSectionJumpNav
          links={[...REFERRAL_SECTIONS]}
          ariaLabel="Jump to referral section"
        />
      </div>
    </section>
  );
}
