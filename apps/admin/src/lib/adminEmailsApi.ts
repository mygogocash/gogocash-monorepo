import type {
  AdminEmailCatalogResponse,
  AdminEmailMemberListResponse,
  AdminOpsRoutingResponse,
} from "@gogocash/contracts";

import client from "@/lib/axios/client";

function withMarket(path: string, market?: string): string {
  if (!market || market === "TH") return path;
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}market=${encodeURIComponent(market)}`;
}

export async function fetchAdminEmailMembers(
  market?: string,
  page = 1,
  limit = 50,
): Promise<AdminEmailMemberListResponse> {
  const res = await client.get<AdminEmailMemberListResponse>(
    withMarket(`/admin/emails/members?page=${page}&limit=${limit}`, market),
  );
  return (
    res.data ?? {
      members: [],
      pagination: { page, limit, total: 0 },
    }
  );
}

export async function fetchAdminEmailCatalog(): Promise<AdminEmailCatalogResponse> {
  const res = await client.get<AdminEmailCatalogResponse>(
    "/admin/emails/catalog",
  );
  return res.data ?? { events: [] };
}

export async function fetchAdminOpsRouting(): Promise<AdminOpsRoutingResponse> {
  const res = await client.get<AdminOpsRoutingResponse>(
    "/admin/emails/ops-routing",
  );
  return (
    res.data ?? {
      shared_mailbox_configured: false,
      events: [],
      admin_emails: [],
    }
  );
}
