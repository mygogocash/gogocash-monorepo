"use client";

import type { AdminV2CommerceOrder } from "@gogocash/contracts";

import { formatDateTimeLine } from "../format";
import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import IdCopy from "../ui/IdCopy";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  formatOrderMoney,
  historyActorLine,
  historyStepLabel,
  itemSizeLabel,
  memberDisplayName,
  orderHistoryOrWaiting,
  orderListStatusTone,
  orderListStatusWord,
  panelActions,
  paymentProviderLabel,
  type OrderNextAction,
} from "./orderModel";

type Props = {
  open: boolean;
  order: AdminV2CommerceOrder | null;
  onClose: () => void;
  /** orders:manage + approver floor already applied by the page. */
  canManage: boolean;
  canRefund: boolean;
  busy: boolean;
  error: string | null;
  onAction: (action: OrderNextAction) => void;
};

/**
 * Order side panel (boards 1B / 1C / 1E). History greys out until #4255 ships
 * it on the live API; mock always fills the timeline.
 */
export default function StoreOrdersPanel({
  open,
  order,
  onClose,
  canManage,
  canRefund,
  busy,
  error,
  onAction,
}: Props) {
  if (!order) {
    return (
      <DetailPanel
        open={open}
        title="Order"
        density="roomy"
        onClose={onClose}
        closeLabel="Close order"
      >
        {null}
      </DetailPanel>
    );
  }

  const word = orderListStatusWord(order.status);
  const history = orderHistoryOrWaiting(order);
  const actions = panelActions(order).filter((action) => {
    if (!canManage) return false;
    if (action.needsRefundPermission && !canRefund) return false;
    return true;
  });
  const name = memberDisplayName(order);

  return (
    <DetailPanel
      open={open}
      title={order.order_number}
      density="roomy"
      recordId={order._id}
      filedAt={order.createdAt}
      status={<StatusPill label={word} tone={orderListStatusTone(word)} />}
      meta={
        <span className="text-ggc-caption text-ggc-ink-muted">
          {formatOrderMoney(order.total_amount, order.currency)}
        </span>
      }
      onClose={onClose}
      closeLabel="Close order"
      footer={
        actions.length > 0 || error ? (
          <div className="flex flex-col gap-2">
            {error ? (
              <p role="alert" className="text-ggc-caption text-ggc-danger m-0">
                {error}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {actions.map((action) => (
                <Button
                  key={action.status}
                  type="button"
                  size="sm"
                  variant={
                    action.tone === "danger"
                      ? "dangerOutline"
                      : action.tone === "secondary"
                        ? "secondary"
                        : "primary"
                  }
                  disabled={busy}
                  onClick={() => onAction(action)}
                >
                  {action.label}
                </Button>
              ))}
            </div>
          </div>
        ) : undefined
      }
    >
      <DetailPanelSection title="Items">
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {order.items.map((item, index) => {
            const size = itemSizeLabel(item);
            return (
              <li
                key={`${item.variant_sku}-${index}`}
                className="flex min-w-0 items-start justify-between gap-3"
              >
                <div className="min-w-0">
                  <p className="text-ggc-body text-ggc-ink m-0 font-medium">
                    {item.title?.trim() || item.variant_sku}
                  </p>
                  {size ? (
                    <p className="text-ggc-caption text-ggc-ink-muted m-0">
                      {size}
                    </p>
                  ) : null}
                  <p className="text-ggc-caption text-ggc-ink-faint m-0">
                    Qty {item.quantity}
                  </p>
                </div>
                <p className="text-ggc-body text-ggc-ink m-0 shrink-0 tabular-nums">
                  {formatOrderMoney(
                    item.unit_amount * item.quantity,
                    item.currency || order.currency,
                  )}
                </p>
              </li>
            );
          })}
        </ul>
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          {paymentProviderLabel(order.payment_provider)}
        </p>
      </DetailPanelSection>

      <DetailPanelSection title="Member">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-ggc-body text-ggc-ink m-0 font-medium">{name}</p>
          <IdCopy
            id={order.user_id}
            copyLabel={`Copy member ID ${order.user_id}`}
          />
        </div>
      </DetailPanelSection>

      <DetailPanelSection title="History">
        {history.kind === "waiting" ? (
          <StateBlock variant="waiting">
            <ol className="m-0 flex list-none flex-col gap-3 p-0">
              {(["Bought", "Packing", "Sent"] as const).map((label) => (
                <li key={label} className="flex min-w-0 flex-col gap-0.5">
                  <p className="text-ggc-body text-ggc-ink m-0 font-medium">
                    {label}
                  </p>
                  <p className="text-ggc-caption text-ggc-ink-muted m-0">—</p>
                </li>
              ))}
            </ol>
          </StateBlock>
        ) : (
          <ol className="m-0 flex list-none flex-col gap-3 p-0">
            {history.steps.map((entry, index) => (
              <li
                key={`${entry.step}-${entry.at}-${index}`}
                className="flex min-w-0 flex-col gap-0.5"
              >
                <p className="text-ggc-body text-ggc-ink m-0 font-medium">
                  {historyStepLabel(entry.step)}
                </p>
                <p className="text-ggc-caption text-ggc-ink-muted m-0">
                  {historyActorLine(entry)}
                </p>
                {entry.note ? (
                  <p className="text-ggc-caption text-ggc-ink-faint m-0">
                    {entry.note}
                  </p>
                ) : null}
              </li>
            ))}
          </ol>
        )}
      </DetailPanelSection>

      {order.admin_note ? (
        <DetailPanelSection title="Admin note">
          <p className="text-ggc-body text-ggc-ink m-0">{order.admin_note}</p>
          {order.updatedAt ? (
            <p className="text-ggc-caption text-ggc-ink-faint m-0">
              Updated {formatDateTimeLine(order.updatedAt)}
            </p>
          ) : null}
        </DetailPanelSection>
      ) : null}
    </DetailPanel>
  );
}
