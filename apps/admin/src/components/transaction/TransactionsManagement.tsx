"use client";

import { ADMIN_V2_TRANSACTIONS_MAX_LIMIT } from "@gogocash/contracts";
import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import { AdminListCard } from "@/components/common/AdminListCard";
import { useAdminCardList } from "@/hooks/useAdminCardList";
import { usePermissions } from "@/hooks/usePermissions";
import { useQuery } from "@tanstack/react-query";
import {
  getTransactionExport,
  getTransactions,
} from "@/lib/api/adminModulesApi";
import { downloadCsv } from "@/lib/csvExport";
import type { Transaction } from "@/types/adminModules";
import { withdrawStatusLabel } from "@/lib/withdrawRowDisplay";
import { ControlButton } from "@/components/ui/control/Control";
import { Modal } from "@/components/ui/modal";
import { AdminPaginationBar } from "@/components/common/AdminPaginationBar";
import { AdminQueryError } from "@/components/common/AdminQueryError";
import { AdminTableSkeleton } from "@/components/common/AdminTableSkeleton";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { canExportTransactions } from "@/redesign/transactions/transactionsModel";
import toast from "react-hot-toast";
import { useId, useState } from "react";

import TransactionDetail, {
  TX_LIST_ROOT,
  transactionAmount,
} from "./TransactionDetail";

/** The UTF-8 byte-order mark, so a spreadsheet reads Thai and Vietnamese. */
const BOM = "\uFEFF";

/**
 * The export reads the list's route, which never answers more than this many
 * rows (`findAll` cuts the export's 10000 to 100, an owner call on #4195).
 */
const EXPORT_ROW_CAP = ADMIN_V2_TRANSACTIONS_MAX_LIMIT;

const COUNT = new Intl.NumberFormat("en-US");

/**
 * What the file holds when the cap cuts it, or null when it holds every
 * transaction. The export sends no filter, so it reads what the list counts:
 * every transaction in the admin's scope, newest first. This page has no
 * filters, so nothing here tells the admin to narrow them.
 */
function exportCut(total: number): string | null {
  if (total <= EXPORT_ROW_CAP) return null;
  return `the newest ${EXPORT_ROW_CAP} of ${COUNT.format(total)} transactions`;
}

export default function TransactionsManagement() {
  const cardList = useAdminCardList();
  const { apiRole } = usePermissions();
  // `GET /admin/transactions/export` is support and up; a viewer gets a 403.
  const mayExport = canExportTransactions(apiRole);
  const headingId = useId();
  const [page, setPage] = useState(1);
  const [txId, setTxId] = useState<string | null>(null);

  // Under the list's root, so a flag write reads the pages again and never
  // another row's open window (#5304 review round 2, L1).
  const listQ = useQuery({
    queryKey: [...TX_LIST_ROOT, page],
    queryFn: () => getTransactions({ page, limit: 12 }),
  });

  const cut = exportCut(listQ.data?.total ?? 0);

  const exportCsv = async () => {
    try {
      const csv = await getTransactionExport();
      // getTransactionExport drops the API's own mark, so there is one.
      downloadCsv("transactions.csv", `${BOM}${csv}`);
      toast.success(cut ? `Exported ${cut}.` : "Exported");
    } catch (err) {
      toast.error(
        getApiErrorMessage(
          err,
          "Couldn't export transactions. Please try again, or contact an administrator if it continues.",
        ),
      );
    }
  };

  if (listQ.isLoading) return <AdminTableSkeleton />;

  if (listQ.isError) {
    return (
      <AdminQueryError
        title="Could not load transactions"
        onRetry={() => void listQ.refetch()}
      />
    );
  }

  const rows = listQ.data?.data ?? [];

  return (
    <div className="space-y-6">
      {mayExport ? (
        <div className="flex flex-wrap items-center justify-end gap-3">
          {cut ? (
            <p className="text-head-sm text-gray-600 tabular-nums dark:text-gray-400">
              {`Export holds only ${cut}.`}
            </p>
          ) : null}
          <ControlButton role="secondary" onClick={() => void exportCsv()}>
            Export CSV
          </ControlButton>
        </div>
      ) : null}
      {!rows.length ? (
        <p className="text-sm text-gray-500">No transactions.</p>
      ) : (
        <>
          {cardList ? (
            <div className="flex flex-col gap-3">
              {rows.map((t: Transaction) => (
                <AdminListCard
                  key={t.id}
                  title={t.userName}
                  subtitle={t.id}
                  status={
                    <span className="text-sm text-gray-800 capitalize dark:text-gray-200">
                      {withdrawStatusLabel(t.status, t.rejection_code)}
                    </span>
                  }
                  facts={[
                    { label: "Merchant", value: t.merchantName },
                    { label: "Amount", value: transactionAmount(t) },
                    { label: "Type", value: t.type },
                  ]}
                  onClick={() => setTxId(t.id)}
                  actions={
                    <ControlButton
                      role="secondary"
                      onClick={() => setTxId(t.id)}
                    >
                      View
                    </ControlButton>
                  }
                />
              ))}
            </div>
          ) : (
            <div
              className={`${ADMIN_TABLE_SCROLL_CLASS} rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]`}
            >
              <table className="min-w-full text-left text-sm">
                <thead className="border-b border-gray-200 text-gray-600 dark:border-gray-800 dark:text-gray-400">
                  <tr>
                    <th className="px-3 py-2 font-medium">Tx</th>
                    <th className="px-3 py-2 font-medium">User</th>
                    <th className="px-3 py-2 font-medium">Merchant</th>
                    <th className="px-3 py-2 font-medium">Amount</th>
                    <th className="px-3 py-2 font-medium">Type</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2 font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                  {rows.map((t: Transaction) => (
                    <tr key={t.id} className="text-gray-800 dark:text-gray-200">
                      <td className="px-3 py-2 font-mono text-xs">{t.id}</td>
                      <td className="px-3 py-2">{t.userName}</td>
                      <td className="px-3 py-2">{t.merchantName}</td>
                      <td className="px-3 py-2 tabular-nums">
                        {transactionAmount(t)}
                      </td>
                      <td className="px-3 py-2 capitalize">{t.type}</td>
                      <td className="px-3 py-2 capitalize">
                        {withdrawStatusLabel(t.status, t.rejection_code)}
                      </td>
                      <td className="px-3 py-2">
                        <ControlButton
                          role="secondary"
                          onClick={() => setTxId(t.id)}
                        >
                          View
                        </ControlButton>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {listQ.data && (
            <AdminPaginationBar
              page={listQ.data.page}
              totalPages={listQ.data.totalPages}
              total={listQ.data.total}
              limit={listQ.data.limit}
              onPageChange={setPage}
            />
          )}
        </>
      )}

      <Modal
        isOpen={Boolean(txId)}
        onClose={() => setTxId(null)}
        className="max-w-lg p-6"
        labelledBy={headingId}
      >
        {/* Keyed per row: each opening reads the record fresh (#5304). */}
        {txId ? (
          <TransactionDetail key={txId} id={txId} headingId={headingId} />
        ) : null}
      </Modal>
    </div>
  );
}
