"use client";

import { useParams, useSearchParams } from "next/navigation";
import type { ReactNode } from "react";

import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { shouldShowMockOtpHint } from "@/lib/mockOtpHint";

import { useFramePageCrumbs, useFramePagePlace } from "../frame/pageCrumbs";

import MemberActivityPage from "./MemberActivityPage";
import MemberBenefitsPage from "./MemberBenefitsPage";
import MemberDeletePage from "./MemberDeletePage";
import { LoadError } from "./MemberDrill";
import MemberHub from "./MemberHub";
import MemberLoginPage from "./MemberLoginPage";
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

/** The trail each section page adds after the member's name. */
const SECTION_CRUMBS: Readonly<Record<string, readonly string[]>> = {
  profile: ["Profile details"],
  "profile-edit": ["Profile details", "Edit"],
  benefits: ["Benefits and scoring"],
  wallet: ["Wallet and conversions"],
  withdrawals: ["Withdrawals"],
  activity: ["Activity"],
  login: ["Login and tracking history"],
  referrals: ["Referrals"],
  delete: ["Delete personal data"],
};

/**
 * `/withdraw/[id]` with the `member` design-mix piece on. `?classic=1` keeps
 * today's page, including its tabs. Slice 1 is the hub and profile details.
 */
export default function MemberRoute({ legacy }: { legacy: ReactNode }) {
  const params = useParams();
  const searchParams = useSearchParams();
  const userId = typeof params.id === "string" ? params.id : "";
  if (searchParams.get("classic") === "1") return <>{legacy}</>;
  return (
    <MemberRedesign
      userId={userId}
      from={searchParams.get("from")}
      section={searchParams.get("section")}
    />
  );
}

function MemberRedesign({
  userId,
  from,
  section,
}: {
  userId: string;
  from: string | null;
  section: string | null;
}) {
  const record = useMemberRecord(userId, from);
  const name =
    record.phase === "ready" ? memberHeading(record.source.user) : "";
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
  useFramePageCrumbs(
    name ? [name, ...(SECTION_CRUMBS[section ?? ""] ?? [])] : [],
  );
  if (record.phase === "loading") {
    return <p className="text-ggc-body text-ggc-ink-muted m-0">Loading…</p>;
  }
  if (record.phase === "error") {
    return <LoadError message={record.message} onRetry={record.retry} />;
  }
  const benefits =
    record.source.creditScoreEnabled || record.source.gogoPassEnabled;
  const links = memberLinks(userId, from, benefits);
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
        log={record.source.user?.userLog}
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
    <MemberHub
      model={buildMemberHub(record.source)}
      links={links}
      sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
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
