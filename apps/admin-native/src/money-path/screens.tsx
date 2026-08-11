/**
 * The eight money-path read screens, defined side by side on purpose.
 *
 * Keeping every column list in one file makes the review that matters cheap:
 * you can see in a single pass that not one of these renders a control, and
 * you can diff each column list against its web screen without opening eight
 * files. The shared render path lives in MoneyPathListScreen.
 *
 * All eight are UNREACHABLE. resolveScreenTarget() sends every money-path route
 * to web unless PARALLEL_RUN_APPROVALS carries an entry for it, and that list is
 * empty. These exist so the parallel-run window is spent reconciling numbers
 * rather than writing screens under time pressure.
 *
 * /withdraw/[id] is NOT here — see its registry entry. It is not a read screen.
 */
import {
  type ConversionRow,
  type MembershipUserRow,
  type MissingOrderRow,
  type StuckReservationRow,
  type SubscriptionRow,
  type TransactionRow,
  type WithdrawFeeCouponRow,
  listConversions,
  listMembershipUsers,
  listMissingOrders,
  listStuckReservations,
  listSubscriptions,
  listTransactions,
  listWithdrawFeeCoupons,
} from "@admin/api/moneyPathReadApi";
import { type AdminWithdrawal, listWithdrawals } from "@admin/api/withdrawApi";
import { formatDateTime } from "@admin/format/dateFormat";
import { formatAmount, formatStatus, formatText } from "./formatMoney";
import { MoneyPathListScreen } from "./MoneyPathListScreen";

const byId = (row: { _id: string }) => row._id;

export function WithdrawScreen() {
  return (
    <MoneyPathListScreen<AdminWithdrawal>
      columns={[
        { label: "User", render: (r) => formatText(r.user_email) },
        // currency is passed rather than assumed: withdrawals are not all THB
        // and a bare "500" beside a USD payout is a 30x misread.
        { label: "Amount", render: (r) => formatAmount(r.amount, r.currency) },
        { label: "Status", render: (r) => formatStatus(r.status) },
        { label: "Method", render: (r) => formatText(r.method) },
        {
          label: "Created",
          render: (r) => formatDateTime(r.created_at, { seconds: false }),
        },
      ]}
      fetch={listWithdrawals}
      keyOf={byId}
      title="Withdrawals"
    />
  );
}

export function TransactionsScreen() {
  return (
    <MoneyPathListScreen<TransactionRow>
      columns={[
        { label: "User", render: (r) => formatText(r.user_id) },
        { label: "Type", render: (r) => formatText(r.type) },
        { label: "Amount", render: (r) => formatAmount(r.amount) },
        { label: "Status", render: (r) => formatStatus(r.status) },
        {
          label: "Created",
          render: (r) => formatDateTime(r.createdAt, { seconds: false }),
        },
      ]}
      fetch={listTransactions}
      keyOf={byId}
      title="Transactions"
    />
  );
}

export function ConversionScreen() {
  return (
    <MoneyPathListScreen<ConversionRow>
      columns={[
        { label: "Offer", render: (r) => formatText(r.offer_name) },
        { label: "Payout", render: (r) => formatAmount(r.payout) },
        { label: "Status", render: (r) => formatStatus(r.status) },
      ]}
      fetch={listConversions}
      keyOf={byId}
      title="Conversions"
    />
  );
}

export function MembershipScreen() {
  return (
    <MoneyPathListScreen<MembershipUserRow>
      columns={[
        { label: "Email", render: (r) => formatText(r.email) },
        { label: "Tier", render: (r) => formatText(r.tier) },
      ]}
      fetch={listMembershipUsers}
      keyOf={byId}
      title="Membership"
    />
  );
}

export function SubscriptionScreen() {
  return (
    <MoneyPathListScreen<SubscriptionRow>
      columns={[
        { label: "User", render: (r) => formatText(r.user_email) },
        { label: "Plan", render: (r) => formatText(r.plan) },
        { label: "Status", render: (r) => formatStatus(r.status) },
      ]}
      fetch={listSubscriptions}
      keyOf={byId}
      title="Subscriptions"
    />
  );
}

export function MissingOrdersScreen() {
  return (
    <MoneyPathListScreen<MissingOrderRow>
      columns={[
        { label: "Offer", render: (r) => formatText(r.offer_name) },
        { label: "User", render: (r) => formatText(r.user_email) },
        { label: "Status", render: (r) => formatStatus(r.status) },
      ]}
      fetch={listMissingOrders}
      keyOf={byId}
      title="Missing orders"
    />
  );
}

export function StuckReservationsScreen() {
  return (
    <MoneyPathListScreen<StuckReservationRow>
      columns={[
        { label: "Offer", render: (r) => formatText(r.offer_name) },
        { label: "Amount", render: (r) => formatAmount(r.amount) },
        // Reserved-at IS the screen: a reservation is "stuck" by age, so the
        // timestamp is the field an operator reads, not decoration.
        {
          label: "Reserved",
          render: (r) => formatDateTime(r.reserved_at, { seconds: false }),
        },
      ]}
      fetch={listStuckReservations}
      keyOf={byId}
      title="Stuck reservations"
    />
  );
}

export function WithdrawFeeCouponScreen() {
  return (
    <MoneyPathListScreen<WithdrawFeeCouponRow>
      columns={[
        { label: "Code", render: (r) => formatText(r.code) },
        { label: "Name", render: (r) => formatText(r.name) },
        { label: "Status", render: (r) => formatStatus(r.status) },
      ]}
      fetch={listWithdrawFeeCoupons}
      keyOf={byId}
      title="Withdraw fee coupons"
    />
  );
}
