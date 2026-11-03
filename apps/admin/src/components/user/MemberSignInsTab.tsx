"use client";

import { ADMIN_V2_SIGN_INS_DEFAULT_LIMIT } from "@gogocash/contracts";
import { useQuery } from "@tanstack/react-query";
import { useId, useState, type ChangeEvent, type FormEvent } from "react";

import { AdminPaginationBar } from "@/components/common/AdminPaginationBar";
import { AdminQueryError } from "@/components/common/AdminQueryError";
import { AdminTableSkeleton } from "@/components/common/AdminTableSkeleton";
import NoData from "@/components/common/NoData";
import Input from "@/components/form/input/InputField";
import Label from "@/components/form/Label";
import Button from "@/components/ui/button/Button";
import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import { getMemberSignIns } from "@/lib/api/adminV2MembersQuestApi";
import {
  NO_MATCHING_SIGN_INS,
  NO_SIGN_INS,
  SIGN_IN_LOG_NOTE,
  signInLines,
  signInsQuery,
  signInsRefusal,
} from "@/lib/memberSignIns";

type Filters = { from: string; to: string; ip: string };

const NO_FILTERS: Filters = { from: "", to: "", ip: "" };

/** The header and body cells of the user log table this tab replaced. */
const TH = "px-3 py-2 text-left font-medium text-gray-600 dark:text-gray-300";
const TD = "px-3 py-2 text-gray-800 dark:text-gray-300";

/**
 * The Login Tracking tab on a member's classic page (#3478): their sign-ins
 * and registrations from the sign-in log, newest first, 20 to a page. From,
 * To and the IP search apply together on Search, as Bangkok days and an IP
 * or its start, and a search starts again at page 1. Every answered read
 * writes one access-log row on the API, so the tab reads once per opening and
 * per page, as the Member emails board does: never from a cache (the IPs
 * leave memory when the tab closes), never again behind the admin's back,
 * never retried.
 */
export default function MemberSignInsTab({ userId }: { userId: string }) {
  const id = useId();
  const [draft, setDraft] = useState<Filters>(NO_FILTERS);
  const [applied, setApplied] = useState<Filters>(NO_FILTERS);
  const [page, setPage] = useState(1);
  const query = signInsQuery({
    ...applied,
    page,
    limit: ADMIN_V2_SIGN_INS_DEFAULT_LIMIT,
  });
  const signInsQ = useQuery({
    queryKey: ["admin", "member-sign-ins", userId, query],
    queryFn: () => getMemberSignIns(userId, query),
    gcTime: 0,
    refetchOnMount: "always",
    retry: false,
  });

  const field =
    (key: keyof Filters) => (event: ChangeEvent<HTMLInputElement>) => {
      const { value } = event.target;
      setDraft((was) => ({ ...was, [key]: value }));
    };
  const search = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setApplied(draft);
    setPage(1);
  };

  let body;
  if (signInsQ.isPending) {
    body = <AdminTableSkeleton rows={4} />;
  } else if (signInsQ.isError) {
    const refusal = signInsRefusal(signInsQ.error);
    body = refusal ? (
      <p role="alert" className="text-head-sm text-red-600 dark:text-red-300">
        {refusal}
      </p>
    ) : (
      <AdminQueryError
        title="Could not load this member's sign-ins"
        onRetry={() => void signInsQ.refetch()}
      />
    );
  } else if (signInsQ.data.meta.total === 0) {
    body = (
      <NoData
        title={
          query.from || query.to || query.ip
            ? NO_MATCHING_SIGN_INS
            : NO_SIGN_INS
        }
      />
    );
  } else {
    const { meta } = signInsQ.data;
    body = (
      <>
        <div
          className={`${ADMIN_TABLE_SCROLL_CLASS} rounded-lg border border-gray-200 dark:border-gray-800`}
        >
          <table className="text-head-sm min-w-full">
            <caption className="sr-only">Sign-ins</caption>
            <thead className="bg-gray-100 dark:bg-white/[0.02]">
              <tr>
                <th className={TH}>Date and time (Bangkok)</th>
                <th className={TH}>Action</th>
                <th className={TH}>IP</th>
                <th className={TH}>App</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
              {signInLines(signInsQ.data.data).map((line) => (
                <tr key={line.id} className="bg-white dark:bg-white/[0.03]">
                  <td className={TD}>
                    {line.time ? `${line.date} ${line.time}` : line.date}
                  </td>
                  <td className={TD}>{line.action}</td>
                  <td className={TD}>
                    <span className="font-mono">{line.ip}</span>
                    {line.unverified ? (
                      <span className="text-head-sm-desc ml-2 font-medium text-amber-700 dark:text-amber-600">
                        Unverified
                      </span>
                    ) : null}
                  </td>
                  <td className={TD}>{line.app}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <AdminPaginationBar
          page={page}
          totalPages={meta.totalPages}
          total={meta.total}
          limit={meta.limit}
          onPageChange={setPage}
        />
      </>
    );
  }

  return (
    <div className="space-y-3">
      <form
        role="search"
        aria-label="Search sign-ins"
        onSubmit={search}
        className="flex flex-wrap items-end gap-3"
      >
        <div className="min-w-40 flex-1">
          <Label htmlFor={`${id}-from`}>From</Label>
          <Input
            id={`${id}-from`}
            type="date"
            value={draft.from}
            onChange={field("from")}
          />
        </div>
        <div className="min-w-40 flex-1">
          <Label htmlFor={`${id}-to`}>To</Label>
          <Input
            id={`${id}-to`}
            type="date"
            value={draft.to}
            onChange={field("to")}
          />
        </div>
        <div className="min-w-40 flex-1">
          <Label htmlFor={`${id}-ip`}>IP address or its start</Label>
          <Input
            id={`${id}-ip`}
            value={draft.ip}
            onChange={field("ip")}
            placeholder="203.0.113."
            maxLength={45}
            autoComplete="off"
          />
        </div>
        <Button type="submit" size="sm">
          Search
        </Button>
      </form>
      <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
        {SIGN_IN_LOG_NOTE}
      </p>
      {body}
    </div>
  );
}
