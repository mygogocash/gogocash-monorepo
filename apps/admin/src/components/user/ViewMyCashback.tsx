import { fetcher } from "@/lib/axios/client";
import { formatDate } from "@/lib/dateFormat";
import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import { useQuery } from "@tanstack/react-query";
import { Modal } from "../ui/modal";
import NoData from "@/components/common/NoData";
import MyCashbackBalancesTable from "@/components/withdraw/MyCashbackBalancesTable";
import { MyCashbackResponse } from "@/types/user";
import { formatPhoneDisplay } from "@/utils/helper";

interface IProp {
  id: string;
  openModal: boolean;
  setOpenModal: React.Dispatch<React.SetStateAction<boolean>>;
}

/**
 * Users → View MyCashback modal. Multi-account rows use the same balances
 * table chrome as Withdraw Benefits (`MyCashbackProfileSection`), not stacked
 * label-value account cards.
 */
const ViewMyCashback = ({ id, openModal, setOpenModal }: IProp) => {
  const { data: myCashback } = useQuery<MyCashbackResponse[]>({
    queryKey: ["getMyCashback", id],
    queryFn: () => fetcher(`/admin/get-mycashback-user/${id}`),
    enabled: !!id,
  });

  return (
    <Modal
      isOpen={Boolean(openModal)}
      onClose={function (): void {
        setOpenModal(false);
      }}
      className="min-h-[300px] max-w-[720px] p-5 lg:p-10"
    >
      <h1 className="text-head-md mb-4 font-semibold text-gray-900 dark:text-white">
        My Cashback
      </h1>
      <div>
        {myCashback && myCashback.length === 0 && (
          <NoData>No cashback found.</NoData>
        )}
        {myCashback && myCashback.length > 0 ? (
          <div
            className={`${ADMIN_TABLE_SCROLL_CLASS} rounded-lg border border-gray-200 dark:border-gray-800`}
            data-testid="view-mycashback-accounts-table"
          >
            <table className="text-head-sm min-w-full">
              <thead className="text-head-sm-desc bg-gray-50 text-left font-medium text-gray-600 dark:bg-white/[0.02] dark:text-gray-400">
                <tr>
                  <th className="px-3 py-2">Phone</th>
                  <th className="px-3 py-2">Buyer ID</th>
                  <th className="px-3 py-2">Created</th>
                  <th className="px-3 py-2">Balances</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                {myCashback.map((cashback) => (
                  <tr
                    key={cashback._id}
                    className="bg-white align-top dark:bg-white/[0.03]"
                  >
                    <td className="px-3 py-3 font-mono text-gray-800 dark:text-gray-300">
                      {formatPhoneDisplay(cashback.phoneNumber)}
                    </td>
                    <td className="px-3 py-3 font-mono text-gray-800 dark:text-gray-300">
                      {cashback.buyerId || "—"}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap text-gray-800 dark:text-gray-300">
                      {formatDate(cashback.createdAt)}
                    </td>
                    <td className="min-w-[16rem] px-3 py-3">
                      <MyCashbackBalancesTable balances={cashback.balance} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
    </Modal>
  );
};
export default ViewMyCashback;
