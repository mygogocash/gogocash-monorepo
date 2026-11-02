import type { CheckWithdrawResponse } from "@mobile/api/walletTypes";
import type { MobileApiRequestOptions } from "@mobile/api/client";
import type { MobileSessionIdentity } from "@mobile/auth/session";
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
 * create/update may return either the `{ message, data, status }` envelope or a
 * bare `WithdrawMethodRecord`. Older API builds returned the bare document from
 * the edit (PATCH) path while create wrapped it — so the client must tolerate
 * both to keep old and new API builds working through a contract change.
 */
export type WithdrawMethodMutationResponse =
  WithdrawMethodRecord | CreateWithdrawMethodResponse;

function isWithdrawMethodEnvelope(
  response: WithdrawMethodMutationResponse,
): response is CreateWithdrawMethodResponse {
  const data = (response as Partial<CreateWithdrawMethodResponse>).data;
  return Boolean(data) && typeof data === "object";
}

/**
 * Extract the saved record from whichever shape the API returned, and throw a
 * real error instead of dereferencing `undefined` when neither shape is
 * present — the write may have already landed, so callers must surface a
 * genuine failure rather than a `TypeError` on `record.account_no`.
 */
export function unwrapWithdrawMethodRecord(
  response: WithdrawMethodMutationResponse | null | undefined,
): WithdrawMethodRecord {
  if (response && typeof response === "object") {
    if (isWithdrawMethodEnvelope(response)) {
      return response.data;
    }
    const record = response as WithdrawMethodRecord;
    if (record._id !== undefined && record.account_no !== undefined) {
      return record;
    }
  }
  throw new Error(
    "The payout method API returned an unexpected response shape.",
  );
}

/**
 * `GET /withdraw/methods-list` returns the bare array today, but the create/edit
 * drift behind #1190 proved this route family's envelope is not stable across
 * API builds. Model both shapes instead of asserting one.
 */
export type WithdrawMethodListResponse =
  | WithdrawMethodRecord[]
  | { message?: string; data: WithdrawMethodRecord[]; status?: string };

function isWithdrawMethodRecord(value: unknown): value is WithdrawMethodRecord {
  if (!value || typeof value !== "object") {
    return false;
  }
  const record = value as Partial<WithdrawMethodRecord>;
  return record._id !== undefined && record.account_no !== undefined;
}

/**
 * Validate the saved-methods list at the API seam. A wrong envelope or a
 * malformed row used to reach `mapWithdrawMethodRecordToPayoutMethod` and throw
 * an untraceable `TypeError` on `account_no` (#1189 on WebKit, #1192 on V8).
 * Failing loudly here puts the query into its error state — a partial list is
 * worse than none on the money path, because a member whose method silently
 * vanished will add a duplicate payout destination.
 */
export function unwrapWithdrawMethodRecords(
  response: WithdrawMethodListResponse | null | undefined,
): WithdrawMethodRecord[] {
  const records = Array.isArray(response)
    ? response
    : Array.isArray((response as { data?: unknown } | null)?.data)
      ? (response as { data: WithdrawMethodRecord[] }).data
      : null;

  if (!records) {
    throw new Error(
      "The payout method list API returned an unexpected response shape.",
    );
  }
  if (!records.every(isWithdrawMethodRecord)) {
    throw new Error(
      "The payout method list API returned an unexpected record shape.",
    );
  }
  return records;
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
  /**
   * #4661: the single-use `payout_wallet` proof, sent as `reauth_proof` only on
   * the one retry the server asked for. Never stored or logged.
   */
  reauthProof?: string;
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

export type WithdrawFeeCouponLookupResponse = {
  code: string;
  name: string;
  id: string;
  discount_mode: "fixed" | "percent" | "waive";
  remaining_uses: number;
  usage_per_user: number;
  start_at: string;
  end_at: string;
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
  get<TResponse = unknown>(
    path: string,
    requestOptions?: MobileApiRequestOptions,
  ): Promise<TResponse>;
  patch<TResponse = unknown>(
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
    requestOptions?: MobileApiRequestOptions,
  ): Promise<TResponse>;
  post<TResponse = unknown>(
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
    requestOptions?: MobileApiRequestOptions,
  ): Promise<TResponse>;
};

// Wired by CustomerMoneyActionScreen in backend mode. Real Nest paths:
// POST /withdraw/check, GET /withdraw/methods-list, POST /withdraw/bank-transfer.
export function createWithdrawApi(
  client: WithdrawBaseClient,
  expectedSessionIdentity?: MobileSessionIdentity,
) {
  const requestOptions = expectedSessionIdentity
    ? { expectedSessionIdentity }
    : undefined;

  // Preserve the original call arity for public/tests callers while ensuring
  // authenticated money operations carry their initiating identity all the
  // way into the shared client's final pre-fetch session check.
  function get<TResponse>(path: string): Promise<TResponse> {
    return requestOptions
      ? client.get<TResponse>(path, requestOptions)
      : client.get<TResponse>(path);
  }

  function patch<TResponse>(
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<TResponse> {
    if (requestOptions) {
      return client.patch<TResponse>(path, body, headers, requestOptions);
    }
    if (headers) {
      return client.patch<TResponse>(path, body, headers);
    }
    return body === undefined
      ? client.patch<TResponse>(path)
      : client.patch<TResponse>(path, body);
  }

  function post<TResponse>(
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<TResponse> {
    if (requestOptions) {
      return client.post<TResponse>(path, body, headers, requestOptions);
    }
    if (headers) {
      return client.post<TResponse>(path, body, headers);
    }
    return body === undefined
      ? client.post<TResponse>(path)
      : client.post<TResponse>(path, body);
  }

  // Play Integrity headers ride as an optional trailing argument. Absent or
  // empty keeps the exact pre-integrity call shape, so a device that attaches
  // nothing (web, iOS, server mode off) sends byte-for-byte what it did before.
  function optionalHeaders(
    extraHeaders?: Record<string, string>,
  ): Record<string, string> | undefined {
    return extraHeaders && Object.keys(extraHeaders).length > 0
      ? extraHeaders
      : undefined;
  }

  return {
    checkBalance() {
      return post<CheckWithdrawResponse>("/withdraw/check");
    },
    listMethods() {
      return get<WithdrawMethodListResponse>("/withdraw/methods-list");
    },
    createMethod(
      body: CreateWithdrawMethodRequest,
      extraHeaders?: Record<string, string>,
    ) {
      return post<WithdrawMethodMutationResponse>(
        "/withdraw/methods",
        body,
        optionalHeaders(extraHeaders),
      );
    },
    updateMethod(
      id: string,
      body: Partial<CreateWithdrawMethodRequest>,
      extraHeaders?: Record<string, string>,
    ) {
      return patch<WithdrawMethodMutationResponse>(
        `/withdraw/methods/${id}`,
        body,
        optionalHeaders(extraHeaders),
      );
    },
    correctPayoutDetails(
      body: {
        account_number: string;
        account_name: string;
        bank_name: string;
        bank_code?: string;
        method_id?: string;
      },
      extraHeaders?: Record<string, string>,
    ) {
      return patch<{
        message: string;
        data: {
          updated: number;
          withdraw_ids: string[];
          method_updated: boolean;
        };
        status: string;
      }>("/withdraw/payout-details", body, optionalHeaders(extraHeaders));
    },
    previewFee(body: {
      amount: number;
      currency?: "THB" | "USD";
      method?: string;
      couponCode?: string;
    }) {
      return post<WithdrawFeePreviewResponse>("/withdraw/preview-fee", {
        amount: body.amount,
        currency: body.currency ?? "THB",
        method: body.method ?? "bank_transfer",
        ...(body.couponCode?.trim()
          ? { coupon_code: body.couponCode.trim().toUpperCase() }
          : {}),
      });
    },
    lookupCoupon(code: string) {
      return post<WithdrawFeeCouponLookupResponse>("/withdraw/coupons/lookup", {
        code: code.trim().toUpperCase(),
      });
    },
    async submitBankTransfer(
      request: WithdrawBankTransferRequest,
      idempotencyKey: string,
      extraHeaders?: Record<string, string>,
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

      return post<WithdrawBankTransferResponse>(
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
          ...extraHeaders,
        },
      );
    },
    /** MiniPay manual withdraw with a durable caller-generated command key. */
    async requestManual(
      request: ManualWithdrawRequest,
      idempotencyKey: string,
      extraHeaders?: Record<string, string>,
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
      const reauthProof = request.reauthProof?.trim() ?? "";

      const response = await post<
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
          ...(reauthProof ? { reauth_proof: reauthProof } : {}),
        },
        {
          "Idempotency-Key": idempotencyKey,
          ...extraHeaders,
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
