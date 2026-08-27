import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { getMobileEnv } from "@mobile/config/env";

export type SpendTxType = "expense" | "income" | "transfer";

export type SpendSummary = {
  month: string;
  expense_minor: number;
  income_minor: number;
  pie: Array<{ category: string; amount_minor: number }>;
  tx_count: number;
};

export type SpendTxRow = {
  id: string;
  occurred_on: string;
  type: SpendTxType;
  amount_minor: number;
  category: string;
  merchant?: string;
  note?: string;
  source: string;
  tags?: string[];
  compare?: boolean;
  missed_cashback?: { href: string; offer_name: string };
};

export type SpendImportJob = {
  job_id: string;
  status: string;
  mapper?: string | null;
  error_code?: string | null;
  row_ok?: number;
  parsed_sum_minor?: number;
  duplicate?: boolean;
};

async function requireSpendClient() {
  const client = await getSharedMobileApiClient(getMobileEnv().apiUrl);
  if (!client) {
    throw new Error("No mobile session store is available.");
  }
  return client;
}

export async function fetchSpendSummary(
  month?: string,
): Promise<SpendSummary> {
  const client = await requireSpendClient();
  const query = month ? `?month=${encodeURIComponent(month)}` : "";
  return client.get<SpendSummary>(`/spend/summary${query}`);
}

export async function fetchSpendTxs(month?: string): Promise<SpendTxRow[]> {
  const client = await requireSpendClient();
  const query = month ? `?month=${encodeURIComponent(month)}` : "";
  return client.get<SpendTxRow[]>(`/spend/txs${query}`);
}

export async function enqueueSpendImport(
  file: Blob,
  filename: string,
): Promise<SpendImportJob> {
  const client = await requireSpendClient();
  const form = new FormData();
  form.append("file", file, filename);
  return client.postFormData<SpendImportJob>("/spend/imports", form);
}

export async function fetchSpendImportJob(
  jobId: string,
): Promise<SpendImportJob> {
  const client = await requireSpendClient();
  return client.get<SpendImportJob>(
    `/spend/imports/${encodeURIComponent(jobId)}`,
  );
}

export async function addSpendTx(body: {
  amount_minor: number;
  type: SpendTxType;
  occurred_on: string;
  category: string;
  note?: string;
  merchant?: string;
  source?: "manual" | "autolog";
}): Promise<{ id: string; duplicate?: boolean }> {
  const client = await requireSpendClient();
  return client.post<{ id: string; duplicate?: boolean }>("/spend/txs", body);
}

export type SpendBankLinkStatus = {
  available: boolean;
  link_status?: "none" | "pending" | "active";
  provider_code?: string | null;
};

export async function fetchSpendBankLinkStatus(): Promise<SpendBankLinkStatus> {
  const client = await requireSpendClient();
  return client.get<SpendBankLinkStatus>("/spend/bank-link");
}

export async function startSpendBankLink(): Promise<{
  connect_url: string;
  expires_at?: string;
}> {
  const client = await requireSpendClient();
  return client.post<{ connect_url: string; expires_at?: string }>(
    "/spend/bank-link/connect",
    {},
  );
}

export async function autologCashbackPurchases(): Promise<{
  added: number;
  skipped: number;
}> {
  const client = await requireSpendClient();
  const payload = await client.post<{ allConversions?: unknown }>(
    "/withdraw/list-check",
    {},
  );
  const conversions = Array.isArray(payload.allConversions)
    ? payload.allConversions
    : [];
  let added = 0;
  let skipped = 0;
  for (const raw of conversions) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    const status = String(row.conversion_status ?? "").toLowerCase();
    if (status === "rejected" || status === "declined") continue;
    const sale = Number(row.sale_amount);
    if (!Number.isFinite(sale) || sale <= 0) continue;
    const occurredOn = spendOccurredOn(
      row.datetime_conversion ?? row.createdAt,
    );
    const conversionId = String(
      row.conversion_id ?? row._id ?? `${occurredOn}-${sale}`,
    );
    const result = await addSpendTx({
      amount_minor: Math.round(sale * 100),
      type: "expense",
      occurred_on: occurredOn,
      category: "Shopping",
      merchant: String(
        row.offer_name_display || row.offer_name || "Cashback",
      ).slice(0, 120),
      note: `cashback:${conversionId}`,
      source: "autolog",
    });
    if (result.duplicate) skipped += 1;
    else added += 1;
  }
  return { added, skipped };
}

function spendOccurredOn(value: unknown): string {
  const ms =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Date.parse(value)
        : value instanceof Date
          ? value.getTime()
          : NaN;
  const stamp = Number.isFinite(ms) ? ms : Date.now();
  return new Date(stamp + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
