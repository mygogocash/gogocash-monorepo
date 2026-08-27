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
}): Promise<{ id: string }> {
  const client = await requireSpendClient();
  return client.post<{ id: string }>("/spend/txs", body);
}
