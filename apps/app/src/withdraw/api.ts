import type { CheckWithdrawResponse } from "@mobile/api/walletTypes";
import {
  isManualWithdrawCurrency,
  MANUAL_WITHDRAW_CURRENCIES,
  type ManualWithdrawCurrency,
} from "@gogocash/contracts";

export type WithdrawMethodRecord = {
  _id: string;
  account_name: string;
  account_no: number | string;
  bank_name: string;
  bank_code?: string;
  is_default?: boolean;
};

export type CreateWithdrawMethodRequest = {
  account_no: string;
  account_name: string;
  bank_name: string;
  bank_code: string;
  is_default: boolean;
};

export type CreateWithdrawMethodResponse = {
  message: string;
  data: WithdrawMethodRecord;
  status: string;
};

/**
 * Both POST /withdraw/methods and PATCH /withdraw/methods/:id are meant to
 * return the { message, data, status } envelope, but a shape drift on either
 * (e.g. a bare Mongo document with no `data` wrapper) must never crash the
 * save/edit flow. Accept the envelope or a bare record, and return null when
 * neither carries a usable record so callers can fail loudly instead of
 * dereferencing `undefined.account_no`.
 */
export function unwrapWithdrawMethodRecord(
  response: unknown,
): WithdrawMethodRecord | null {
  if (!response || typeof response !== "object") {
    return null;
  }
  const envelope = response as { data?: unknown };
  const candidate =
    envelope.data && typeof envelope.data === "object"
      ? envelope.data
      : response;
  if (
    !candidate ||
    typeof candidate !== "object" ||
    (candidate as { _id?: unknown })._id === undefined
  ) {
    return null;
  }
  return candidate as WithdrawMethodRecord;
}

export type WithdrawBankTransferRequest = {
  accountName: string;
  accountNumber: string;
  amountNet: number;
  bankName: string;
  currency?: "THB" | "USD";
  couponCode?: string;
  /** #1159 — opt-in MyCashback companion; omitted/false = GGC only. */
  includeMyCashback?: boolean;
};

export {
  isManualWithdrawCurrency,
  MANUAL_WITHDRAW_CURRENCIES,
  type ManualWithdrawCurrency,
};

export type ManualWithdrawRequest = {
  address: string;
  amount: number;
  currency: ManualWithdrawCurrency;
};

export type WithdrawFeePreviewResponse = {
  available_balance: number;
  min_withdraw: number;
  base_fee: number;
  discount: number;
  final_fee: number;
  you_will_receive: number;
  remaining_cashback: number;
  currency: string;
  coupon?: { code: string; name: string; id?: string };
};

export type WithdrawBankTransferRecord = {
  _id: string;
  status: string;
};

export type WithdrawBankTransferResponse =
  | WithdrawBankTransferRecord
  | {
      message: string;
      data: WithdrawBankTransferRecord;
      status: "success";
      reused: boolean;
    };

export type WithdrawBaseClient = {
  get<TResponse = unknown>(path: string): Promise<TResponse>;
  patch<TResponse = unknown>(
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<TResponse>;
  post<TResponse = unknown>(
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<TResponse>;
};

// Wired by CustomerMoneyActionScreen in backend mode. Real Nest paths:
// POST /withdraw/check, GET /withdraw/methods-list, POST /withdraw/bank-transfer.
export function createWithdrawApi(client: WithdrawBaseClient) {
  return {
    checkBalance() {
      return client.post<CheckWithdrawResponse>("/withdraw/check");
    },
    listMethods() {
      return client.get<WithdrawMethodRecord[]>("/withdraw/methods-list");
    },
    createMethod(body: CreateWithdrawMethodRequest) {
      return client.post<CreateWithdrawMethodResponse>(
        "/withdraw/methods",
        body,
      );
    },
    updateMethod(id: string, body: Partial<CreateWithdrawMethodRequest>) {
      return client.patch<CreateWithdrawMethodResponse>(
        `/withdraw/methods/${id}`,
        body,
      );
    },
    previewFee(body: {
      amount: number;
      currency?: "THB" | "USD";
      method?: string;
      couponCode?: string;
    }) {
      return client.post<WithdrawFeePreviewResponse>("/withdraw/preview-fee", {
        amount: body.amount,
        currency: body.currency ?? "THB",
        method: body.method ?? "bank_transfer",
        ...(body.couponCode?.trim()
          ? { coupon_code: body.couponCode.trim().toUpperCase() }
          : {}),
      });
    },
    async submitBankTransfer(
      request: WithdrawBankTransferRequest,
      idempotencyKey: string,
    ) {
      if (!idempotencyKey) {
        throw new Error("submitBankTransfer requires an Idempotency-Key");
      }

      const accountName = request.accountName.trim();
      const accountNumber = request.accountNumber.trim();
      const bankName = request.bankName.trim();
      if (!accountName || !accountNumber || !bankName) {
        throw new Error(
          "submitBankTransfer requires account name, number, and bank",
        );
      }
      if (!(request.amountNet > 0)) {
        throw new Error("submitBankTransfer requires a positive amount");
      }

      return client.post<WithdrawBankTransferResponse>(
        "/withdraw/bank-transfer",
        {
          account_name: accountName,
          account_number: accountNumber,
          amount_net: request.amountNet,
          amount_total: request.amountNet,
          bank_name: bankName,
          conversion_ids: [],
          currency: request.currency ?? "THB",
          percent_fee: 0,
          include_mycashback: request.includeMyCashback === true,
          ...(request.couponCode?.trim()
            ? { coupon_code: request.couponCode.trim().toUpperCase() }
            : {}),
        },
        {
          "Idempotency-Key": idempotencyKey,
        },
      );
    },
    /** MiniPay manual withdraw with a durable caller-generated command key. */
    async requestManual(
      request: ManualWithdrawRequest,
      idempotencyKey: string,
    ) {
      if (!idempotencyKey) {
        throw new Error("requestManual requires an Idempotency-Key");
      }
      const address = request.address.trim();
      if (!/^0x[a-fA-F0-9]{40}$/.test(address)) {
        throw new Error("requestManual requires a valid EVM address");
      }
      if (!isManualWithdrawCurrency(request.currency)) {
        throw new Error("requestManual requires USDT, USDC, or cUSD");
      }
      if (!(request.amount > 0)) {
        throw new Error("requestManual requires a positive amount");
      }

      const response = await client.post<
        {
          success?: boolean;
          data?: WithdrawBankTransferRecord;
          reused?: boolean;
        } & WithdrawBankTransferRecord
      >(
        "/withdraw/request-manual",
        {
          address,
          amount: request.amount,
          currency: request.currency,
        },
        {
          "Idempotency-Key": idempotencyKey,
        },
      );

      // Nest returns `{ success: true, data: record }`. Normalize to the same
      // confirmation envelope bank-transfer callers already understand.
      if (
        response &&
        typeof response === "object" &&
        response.data &&
        typeof response.data === "object"
      ) {
        return {
          status: "success" as const,
          data: response.data,
          reused: response.reused === true,
        };
      }

      return response as WithdrawBankTransferResponse;
    },
  };
}
