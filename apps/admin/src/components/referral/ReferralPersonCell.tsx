"use client";

import CopyButton from "@/components/ui/CopyButton";

/**
 * One person in a referral table: avatar, username, then the user id.
 *
 * The pattern is the GoGoCash Users table's own — the owner named it as the
 * reference on 2026-09-13. Shared by the main Referrals table and by the
 * Referrals tab on a member's page so the two cannot drift; they live on
 * different screens, so nobody would notice if they did.
 *
 * THE ID, NOT THE EMAIL. A member can sign up with a phone number and never
 * have an email at all, so an email line would be blank for exactly the people
 * these tables exist to trace. The id is also what every other admin screen
 * searches on.
 */
export default function ReferralPersonCell({
  name,
  id,
  who,
}: {
  name: string;
  id: string;
  /** "inviter" or "friend" — names the copy button so the two never blur. */
  who: string;
}) {
  return (
    <div className="flex items-center">
      <div className="h-10 w-10 flex-shrink-0">
        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-gray-300 dark:bg-white/[0.03]">
          {/* design-ok: the avatar from UsersTable, class for class. */}
          <span className="text-sm font-medium text-gray-700 dark:text-gray-200">
            {name ? name.charAt(0).toUpperCase() : ""}
          </span>
        </div>
      </div>
      <div className="ml-4">
        {/* design-ok: the name and id lines from UsersTable, class for class. */}
        <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
          {/* A member without a username is real data; a blank cell reads as a
              broken row, so it says so. */}
          {name || "—"}
        </div>
        {/* design-ok: UsersTable's id line, class for class. */}
        <div className="flex items-center text-xs text-gray-500 dark:text-gray-400">
          <span>{id ? `ID: ${id}` : "ID: -"}</span>
          <CopyButton value={id} title={`Copy ${who} user ID`} />
        </div>
      </div>
    </div>
  );
}
