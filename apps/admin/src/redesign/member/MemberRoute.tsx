"use client";

import {
  useParams,
  usePathname,
  useRouter,
  useSearchParams,
} from "next/navigation";
import { useEffect, type ReactNode } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { shouldShowMockOtpHint } from "@/lib/mockOtpHint";
import { isSuperadminApiRole } from "@/lib/rbac/roles";

import { useFramePageCrumbs, useFramePagePlace } from "../frame/pageCrumbs";
import MemberMergePage from "../merge/MemberMergePage";
import ErrorLine from "../ui/ErrorLine";

import MemberActivityPage from "./MemberActivityPage";
import MemberBenefitsPage from "./MemberBenefitsPage";
import MemberDeletePage from "./MemberDeletePage";
import MemberHub from "./MemberHub";
import MemberLoginPage from "./MemberLoginPage";
import MemberMessagesPage from "./MemberMessagesPage";
import MemberProfileEditPage from "./MemberProfileEditPage";
import MemberProfilePage from "./MemberProfilePage";
import MemberReferralsPage from "./MemberReferralsPage";
import MemberWalletPage from "./MemberWalletPage";
import MemberWithdrawalsPage from "./MemberWithdrawalsPage";
import { memberHome, memberLinks, type MemberLinks } from "./memberLinks";
import {
  buildMemberHub,
  buildMemberProfile,
  memberHeading,
  type MemberSource,
} from "./memberModel";
import { useMemberQuestPoints } from "./useMemberQuestPoints";
import { useMemberRecord } from "./useMemberRecord";
import { useMemberSignIns } from "./useMemberSignIns";

/**
 * The trail each section page adds after the member's name. A crumb before
 * the page you are on names the section it opens.
 */
const SECTION_CRUMBS: Readonly<
  Record<string, readonly (string | { label: string; opens: "profile" })[]>
> = {
  profile: ["Profile details"],
  "profile-edit": [{ label: "Profile details", opens: "profile" }, "Edit"],
  benefits: ["Benefits and scoring"],
  wallet: ["Wallet and conversions"],
  withdrawals: ["Withdrawals"],
  activity: ["Activity"],
  login: ["Login and tracking history"],
  referrals: ["Referrals"],
  messages: ["Messages"],
  delete: ["Delete personal data"],
  merge: ["Merge two accounts"],
};

/**
 * Sections only a Super Admin may open: the merge routes are
 * `@Roles('superadmin')` on the API (#4336), and so is the Messages read
 * (#5723 slice 2.4, as the member emails, #4232 decision 2).
 */
const SUPER_ADMIN_SECTIONS: ReadonlySet<string> = new Set([
  "merge",
  "messages",
]);

/**
 * `/withdraw/[id]` with the `member` design-mix piece on. `?classic=1` keeps
 * today's page, including its tabs. Slice 1 is the hub and profile details.
 * `merge` is the `merge` piece (#4337): More actions › Merge with another
 * account and `?section=merge`, for Super Admins only. `?section=messages`
 * (#5723 slice 2.4) is the member's Messages tab, for Super Admins only.
 */
export default function MemberRoute({
  legacy,
  merge = false,
}: {
  legacy: ReactNode;
  merge?: boolean;
}) {
  const params = useParams();
  const searchParams = useSearchParams();
  const userId = typeof params.id === "string" ? params.id : "";
  if (searchParams.get("classic") === "1") return <>{legacy}</>;
  const section = searchParams.get("section");
  return (
    <MemberRedesign
      userId={userId}
      from={searchParams.get("from")}
      // With the piece off, `?section=merge` is just the hub.
      section={section === "merge" && !merge ? null : section}
      merge={merge}
    />
  );
}

function MemberRedesign({
  userId,
  from,
  section,
  merge,
}: {
  userId: string;
  from: string | null;
  section: string | null;
  merge: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname() || "";
  // The merge routes and the Messages read are @Roles('superadmin') on the
  // API (#4336, #5723), so only a Super Admin is offered their item, card or
  // page; anyone else who opens `?section=merge` or `?section=messages` gets
  // Access denied, named as the guards name it.
  const { apiRole, ready } = usePermissions();
  const superAdmin = isSuperadminApiRole(apiRole);
  const superAdminSection = SUPER_ADMIN_SECTIONS.has(section ?? "");
  const sectionDenied = superAdminSection && ready && !superAdmin;
  useEffect(() => {
    if (sectionDenied)
      router.replace(`/403?from=${encodeURIComponent(pathname)}`);
  }, [sectionDenied, pathname, router]);
  const record = useMemberRecord(userId, from);
  const name =
    record.phase === "ready"
      ? memberHeading(record.source.user, record.source.routeUserId)
      : "";
  // The board's trail: "… › Withdraw requests › Somchai Jaidee", then the
  // section a card opens.
  // A member lives under Members, wherever they were opened from: the
  // breadcrumb shows that home, the hub's back link returns to the list.
  useFramePagePlace(
    memberHome(
      from,
      record.phase === "ready" ? record.source.myCashbackOnly : null,
    ),
  );
  // The member's name opens the hub, and Profile details opens its section
  // from Edit, so the trail is a way back up (review r2 on #8894, L2).
  const crumbLinks = memberLinks(userId, from, false);
  useFramePageCrumbs(
    name
      ? [
          { label: name, href: crumbLinks.hub },
          ...(SECTION_CRUMBS[section ?? ""] ?? []).map((crumb) =>
            typeof crumb === "string"
              ? crumb
              : { label: crumb.label, href: crumbLinks[crumb.opens] },
          ),
        ]
      : [],
  );
  if (sectionDenied) {
    return <p className="text-ggc-body text-ggc-ink-muted m-0">Redirecting…</p>;
  }
  // Loading and an HTTP failure share one line, so a wait's status region is
  // already there. A member with no id has no HTTP error; that sentence stays.
  const failed = record.phase === "error" ? record : null;
  const httpError = failed != null && failed.error != null;
  const showLoading =
    record.phase === "loading" || (Boolean(superAdminSection) && !ready);
  if (showLoading || httpError) {
    return (
      <>
        {showLoading ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">Loading…</p>
        ) : null}
        <ErrorLine
          error={httpError && failed ? failed.error : null}
          op="read"
          about="Could not load this member."
          onRetry={httpError && failed ? failed.retry : undefined}
          onReload={httpError && failed ? failed.retry : undefined}
          listHref={memberHome(from, null)}
        />
      </>
    );
  }
  if (record.phase === "error") {
    return (
      <p className="text-ggc-body text-ggc-ink-muted m-0">{record.message}</p>
    );
  }
  const benefits =
    record.source.creditScoreEnabled || record.source.gogoPassEnabled;
  const links = memberLinks(
    userId,
    from,
    benefits,
    record.source.myCashbackOnly,
  );
  if (section === "profile") {
    return <MemberProfileSection source={record.source} links={links} />;
  }
  if (section === "wallet") {
    const profile = buildMemberProfile(record.source);
    return (
      <MemberWalletPage
        userId={profile.userId}
        heading={profile.heading}
        chip={profile.chip}
        links={links}
        figures={record.source}
      />
    );
  }
  if (section === "merge") {
    const profile = buildMemberProfile(record.source);
    return (
      <MemberMergePage
        userId={profile.userId}
        from={from}
        heading={profile.heading}
        username={record.source.user?.username ?? null}
        chip={profile.chip}
        links={links}
      />
    );
  }
  if (section === "delete") {
    const profile = buildMemberProfile(record.source);
    return (
      <MemberDeletePage
        heading={profile.heading}
        chip={profile.chip}
        links={links}
        deleted={profile.deleted}
      />
    );
  }
  if (section === "referrals") {
    const profile = buildMemberProfile(record.source);
    return (
      <MemberReferralsPage
        userId={profile.userId}
        heading={profile.heading}
        chip={profile.chip}
        links={links}
      />
    );
  }
  if (section === "login") {
    const profile = buildMemberProfile(record.source);
    return (
      <MemberLoginPage
        userId={profile.userId}
        heading={profile.heading}
        chip={profile.chip}
        links={links}
      />
    );
  }
  if (section === "messages") {
    const profile = buildMemberProfile(record.source);
    return (
      <MemberMessagesPage
        userId={profile.userId}
        heading={profile.heading}
        chip={profile.chip}
        links={links}
      />
    );
  }
  if (section === "activity") {
    const profile = buildMemberProfile(record.source);
    return (
      <MemberActivityPage
        userId={profile.userId}
        heading={profile.heading}
        chip={profile.chip}
        links={links}
      />
    );
  }
  if (section === "withdrawals") {
    const profile = buildMemberProfile(record.source);
    return (
      <MemberWithdrawalsPage
        userId={profile.userId}
        heading={profile.heading}
        chip={profile.chip}
        links={links}
      />
    );
  }
  if (section === "benefits" && benefits) {
    const profile = buildMemberProfile(record.source);
    return (
      <MemberBenefitsPage
        userId={profile.userId}
        username={record.source.user?.username ?? ""}
        heading={profile.heading}
        chip={profile.chip}
        links={links}
      />
    );
  }
  if (section === "profile-edit") {
    const profile = buildMemberProfile(record.source);
    return (
      <MemberProfileEditPage
        user={record.source.user ?? {}}
        userId={profile.userId}
        chip={profile.chip}
        deleted={profile.deleted}
        links={links}
        showMockOtpHint={shouldShowMockOtpHint()}
      />
    );
  }
  return (
    <MemberHubSection
      source={record.source}
      links={links}
      sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
      mergeHref={merge && superAdmin ? links.merge : null}
      messages={superAdmin}
    />
  );
}

/**
 * The hub is the only view that draws the newest sign-ins (Last login and the
 * Login and tracking card, #3478), so only it reads them: a section page never
 * asks for, or logs a read of, sign-ins it does not show.
 */
function MemberHubSection({
  source,
  links,
  sample,
  mergeHref,
  messages,
}: {
  source: MemberSource;
  links: MemberLinks;
  sample: boolean;
  mergeHref: string | null;
  /** The Messages card, for a Super Admin (#5723 slice 2.4). */
  messages: boolean;
}) {
  const signIns = useMemberSignIns(source.routeUserId);
  return (
    <MemberHub
      model={buildMemberHub({ ...source, signIns }, { messages })}
      links={links}
      sample={sample}
      mergeHref={mergeHref}
    />
  );
}

/**
 * Profile details is the only page that draws the member's quest points
 * (#4068), so only it reads them: the hub and the other sections never
 * ask the API to rank a quest board they do not show.
 */
function MemberProfileSection({
  source,
  links,
}: {
  source: MemberSource;
  links: MemberLinks;
}) {
  const questPoints = useMemberQuestPoints(source);
  return (
    <MemberProfilePage
      model={buildMemberProfile({ ...source, questPoints })}
      links={links}
    />
  );
}
