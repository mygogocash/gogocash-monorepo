"use client";

import { useParams, useSearchParams } from "next/navigation";
import type { ReactNode } from "react";

import Button from "../ui/Button";

import MemberHub from "./MemberHub";
import MemberProfilePage from "./MemberProfilePage";
import { memberLinks } from "./memberLinks";
import { buildMemberHub, buildMemberProfile } from "./memberModel";
import { useMemberRecord } from "./useMemberRecord";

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
  if (record.phase === "loading") {
    return <p className="text-ggc-body text-ggc-ink-muted m-0">Loading…</p>;
  }
  if (record.phase === "error") {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-ggc-body text-ggc-danger m-0">{record.message}</p>
        <Button variant="secondary" size="header" onClick={record.retry}>
          Try again
        </Button>
      </div>
    );
  }
  const benefits =
    record.source.creditScoreEnabled || record.source.gogoPassEnabled;
  const links = memberLinks(userId, from, benefits);
  if (section === "profile") {
    return (
      <MemberProfilePage
        model={buildMemberProfile(record.source)}
        links={links}
      />
    );
  }
  return <MemberHub model={buildMemberHub(record.source)} links={links} />;
}
