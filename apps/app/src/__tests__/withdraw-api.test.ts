import { describe, expect, it, vi } from "vitest";

import {
  createWithdrawApi,
  unwrapWithdrawMethodRecord,
  unwrapWithdrawMethodRecords,
  type WithdrawBaseClient,
} from "@mobile/withdraw/api";
import {
  mapWithdrawMethodRecordToPayoutMethod,
  parseAccountNumberForApi,
  parsePayoutAccountForApi,
} from "@mobile/withdraw/payoutMethodModel";

function createBaseClient() {
  return {
    get: vi.fn(async () => []),
    patch: vi.fn(async () => ({
      message: "Withdraw method updated",
      data: {
        _id: "method-1",
        account_name: "Demo",
        account_no: "1",
        bank_name: "SCB",
      },
      status: "success",
    })),
    post: vi.fn(async () => ({ _id: "withdraw-1", status: "pending" })),
  } as WithdrawBaseClient & {
    get: ReturnType<typeof vi.fn>;
    patch: ReturnType<typeof vi.fn>;
    post: ReturnType<typeof vi.fn>;
  };
}

describe("createWithdrawApi", () => {
  it("checkBalance > posts to /withdraw/check", async () => {
    const client = createBaseClient();
    const api = createWithdrawApi(client);

    await api.checkBalance();

    expect(client.post).toHaveBeenCalledWith("/withdraw/check");
  });

  it("listMethods > gets /withdraw/methods-list", async () => {
    const client = createBaseClient();
    const api = createWithdrawApi(client);

    await api.listMethods();

    expect(client.get).toHaveBeenCalledWith("/withdraw/methods-list");
  });

  it("correctPayoutDetails > patches /withdraw/payout-details", async () => {
    const client = createBaseClient();
    const api = createWithdrawApi(client);

    await api.correctPayoutDetails({
      account_number: "1234567890",
      account_name: "Somchai",
      bank_name: "Krungthai",
    });

    expect(client.patch).toHaveBeenCalledWith("/withdraw/payout-details", {
      account_number: "1234567890",
      account_name: "Somchai",
      bank_name: "Krungthai",
    });
  });

  it("pins payout reads, payout writes, and withdrawals to the initiating account", async () => {
    const client = createBaseClient();
    const requestIdentity = {
      accessToken: "backend-user-a",
      accountId: "user-a",
    };
    const requestOptions = { expectedSessionIdentity: requestIdentity };
    const api = createWithdrawApi(client, requestIdentity);

    await api.listMethods();
    await api.updateMethod("method-1", { is_default: false });
    await api.submitBankTransfer(
      {
        accountName: "User A",
        accountNumber: "0891234567",
        amountNet: 100,
        bankName: "PromptPay",
      },
      "user-a-command",
    );

    expect(client.get).toHaveBeenCalledWith(
      "/withdraw/methods-list",
      requestOptions,
    );
    expect(client.patch).toHaveBeenCalledWith(
      "/withdraw/methods/method-1",
      { is_default: false },
      undefined,
      requestOptions,
    );
    expect(client.post).toHaveBeenCalledWith(
      "/withdraw/bank-transfer",
      expect.objectContaining({ account_name: "User A", amount_net: 100 }),
      { "Idempotency-Key": "user-a-command" },
      requestOptions,
    );
  });

  it("createMethod > posts to /withdraw/methods", async () => {
    const client = createBaseClient();
    const api = createWithdrawApi(client);

    await api.createMethod({
      account_name: "Demo Shopper",
      account_no: "0012345678",
      bank_name: "Kasikorn Bank",
      bank_code: "004",
      is_default: true,
    });

    expect(client.post).toHaveBeenCalledWith("/withdraw/methods", {
      account_name: "Demo Shopper",
      account_no: "0012345678",
      bank_name: "Kasikorn Bank",
      bank_code: "004",
      is_default: true,
    });
  });

  it.each([
    ["0012345678", "0012345678"],
    [42, "42"],
    [1e3, "1000"],
    ["12-34", "1234"],
    [" 1234 ", "1234"],
    ["0012 3456 7890", "001234567890"],
  ])(
    "account-number boundary > accepts %p as exact string %s",
    (input, expected) => {
      expect(parseAccountNumberForApi(input as never)).toBe(expected);
    },
  );

  it.each([
    1.5,
    -1,
    Number.MAX_SAFE_INTEGER + 1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    "1e3",
    "****7890",
    "****3210",
    "abc123",
    "",
  ])("account-number boundary > rejects invalid input %p", (input) => {
    expect(() => parseAccountNumberForApi(input as never)).toThrow(
      /account number/i,
    );
  });

  it("parsePayoutAccountForApi > crypto > accepts a checksummed EVM address", () => {
    const address = `0x${"Ab".repeat(20)}`;
    expect(parsePayoutAccountForApi(address, "crypto")).toBe(address);
  });

  it("parsePayoutAccountForApi > crypto > rejects a non-EVM value", () => {
    expect(() => parsePayoutAccountForApi("0012345678", "crypto")).toThrow(
      /EVM/i,
    );
  });

  it("legacy response boundary > normalizes a safe numeric account number", () => {
    expect(
      mapWithdrawMethodRecordToPayoutMethod({
        _id: "legacy-method",
        account_name: "Legacy Shopper",
        account_no: 1000,
        bank_name: "SCB",
      }).accountNo,
    ).toBe("1000");
  });

  it("legacy response boundary > rejects an unsafe numeric account number", () => {
    expect(() =>
      mapWithdrawMethodRecordToPayoutMethod({
        _id: "unsafe-method",
        account_name: "Unsafe Shopper",
        account_no: Number.MAX_SAFE_INTEGER + 1,
        bank_name: "SCB",
      }),
    ).toThrow(/account number/i);
  });

  it("updateMethod > patches /withdraw/methods/:id", async () => {
    const client = createBaseClient();
    const api = createWithdrawApi(client);

    await api.updateMethod("method-1", { is_default: false });

    expect(client.patch).toHaveBeenCalledWith("/withdraw/methods/method-1", {
      is_default: false,
    });
    expect(client.post).not.toHaveBeenCalled();
    expect(client.get).not.toHaveBeenCalled();
  });

  it("unwrapWithdrawMethodRecord > given the { message, data, status } envelope > returns data (create shape)", () => {
    const record = {
      _id: "method-1",
      account_name: "Demo",
      account_no: "0891234567",
      bank_name: "SCB",
    };

    expect(
      unwrapWithdrawMethodRecord({
        message: "Withdraw method created",
        data: record,
        status: "success",
      }),
    ).toBe(record);
  });

  it("unwrapWithdrawMethodRecord > given a bare document > returns it (legacy edit shape)", () => {
    // Older API builds returned the bare Mongoose document from PATCH; the
    // client must not read `.data` off it and throw on `account_no`.
    const record = {
      _id: "method-2",
      account_name: "Demo",
      account_no: "1234567890",
      bank_name: "PromptPay",
    };

    expect(unwrapWithdrawMethodRecord(record)).toBe(record);
  });

  it.each([null, undefined, {}, { message: "ok", status: "success" }])(
    "unwrapWithdrawMethodRecord > given an unexpected shape %p > throws a real error instead of dereferencing undefined",
    (response) => {
      expect(() => unwrapWithdrawMethodRecord(response as never)).toThrow(
        /unexpected response shape/i,
      );
    },
  );

  // #1189 / #1192 — the same defect fingerprinted twice: WebKit reported
  // "undefined is not an object (evaluating 't.account_no')" and V8 reported
  // "Cannot read properties of undefined (reading 'account_no')". Both were the
  // mapper dereferencing a record the API never sent.
  it("unwrapWithdrawMethodRecords > given a bare array > returns the rows", () => {
    const rows = [
      {
        _id: "method-1",
        account_name: "Demo",
        account_no: "0891234567",
        bank_name: "SCB",
      },
    ];

    expect(unwrapWithdrawMethodRecords(rows)).toBe(rows);
  });

  it("unwrapWithdrawMethodRecords > given the { message, data, status } envelope > returns data", () => {
    const rows = [
      {
        _id: "method-1",
        account_name: "Demo",
        account_no: "0891234567",
        bank_name: "SCB",
      },
    ];

    expect(
      unwrapWithdrawMethodRecords({
        message: "Withdraw method list",
        data: rows,
        status: "success",
      }),
    ).toBe(rows);
  });

  it.each([null, undefined, {}, { data: null }, { message: "ok" }])(
    "unwrapWithdrawMethodRecords > given an unexpected shape %p > throws a real error",
    (response) => {
      expect(() => unwrapWithdrawMethodRecords(response as never)).toThrow(
        /unexpected response shape/i,
      );
    },
  );

  it.each([[[null]], [[undefined]], [[{ account_name: "Demo" }]]])(
    "unwrapWithdrawMethodRecords > given a malformed row %p > throws instead of a TypeError on account_no",
    (rows) => {
      expect(() => unwrapWithdrawMethodRecords(rows as never)).toThrow(
        /unexpected record shape/i,
      );
    },
  );

  it("mapWithdrawMethodRecordToPayoutMethod > given a missing record > names the contract break", () => {
    expect(() =>
      mapWithdrawMethodRecordToPayoutMethod(undefined as never),
    ).toThrow(/unexpected record shape/i);
    expect(() => mapWithdrawMethodRecordToPayoutMethod(null as never)).toThrow(
      /unexpected record shape/i,
    );
  });

  it("submitBankTransfer > given idempotency key > posts bank-transfer body with header", async () => {
    const client = createBaseClient();
    const api = createWithdrawApi(client);

    await api.submitBankTransfer(
      {
        accountName: "Kunanon Jarat",
        accountNumber: "0891234567",
        amountNet: 500,
        bankName: "PromptPay",
      },
      "idem-123",
    );

    expect(client.post).toHaveBeenCalledWith(
      "/withdraw/bank-transfer",
      {
        account_name: "Kunanon Jarat",
        account_number: "0891234567",
        amount_net: 500,
        amount_total: 500,
        bank_name: "PromptPay",
        conversion_ids: [],
        currency: "THB",
        percent_fee: 0,
        include_mycashback: false,
      },
      { "Idempotency-Key": "idem-123" },
    );
  });

  describe("Play Integrity extra headers", () => {
    // Obviously fake values: the real token and nonce never reach fixtures.
    const integrityHeaders = {
      "X-Play-Integrity-Nonce": "fake-nonce-000000000000000000000000000000000",
      "X-Play-Integrity-Token": "fake-integrity-token",
    };

    it("submitBankTransfer > given extra headers > merges them after the Idempotency-Key", async () => {
      const client = createBaseClient();
      const api = createWithdrawApi(client);

      await api.submitBankTransfer(
        {
          accountName: "Kunanon Jarat",
          accountNumber: "0891234567",
          amountNet: 500,
          bankName: "PromptPay",
        },
        "idem-123",
        integrityHeaders,
      );

      expect(client.post).toHaveBeenCalledWith(
        "/withdraw/bank-transfer",
        expect.objectContaining({ amount_net: 500 }),
        { "Idempotency-Key": "idem-123", ...integrityHeaders },
      );
    });

    it("createMethod > given extra headers > sends them with the method body", async () => {
      const client = createBaseClient();
      const api = createWithdrawApi(client);
      const body = {
        account_name: "Demo Shopper",
        account_no: "0012345678",
        bank_name: "Kasikorn Bank",
        bank_code: "004",
        is_default: true,
      };

      await api.createMethod(body, integrityHeaders);

      expect(client.post).toHaveBeenCalledWith(
        "/withdraw/methods",
        body,
        integrityHeaders,
      );
    });

    it("updateMethod and correctPayoutDetails > given extra headers > carry them on the PATCH with the initiating identity", async () => {
      const client = createBaseClient();
      const requestIdentity = {
        accessToken: "backend-user-a",
        accountId: "user-a",
      };
      const api = createWithdrawApi(client, requestIdentity);

      await api.updateMethod(
        "method-1",
        { is_default: false },
        { "X-Play-Integrity-Error": "-1" },
      );
      await api.correctPayoutDetails(
        {
          account_number: "1234567890",
          account_name: "Somchai",
          bank_name: "Krungthai",
        },
        integrityHeaders,
      );

      expect(client.patch).toHaveBeenNthCalledWith(
        1,
        "/withdraw/methods/method-1",
        { is_default: false },
        { "X-Play-Integrity-Error": "-1" },
        { expectedSessionIdentity: requestIdentity },
      );
      expect(client.patch).toHaveBeenNthCalledWith(
        2,
        "/withdraw/payout-details",
        {
          account_number: "1234567890",
          account_name: "Somchai",
          bank_name: "Krungthai",
        },
        integrityHeaders,
        { expectedSessionIdentity: requestIdentity },
      );
    });

    it("given empty extra headers > keeps the exact legacy call shape", async () => {
      const client = createBaseClient();
      const api = createWithdrawApi(client);

      await api.createMethod(
        {
          account_name: "Demo Shopper",
          account_no: "0012345678",
          bank_name: "Kasikorn Bank",
          bank_code: "004",
          is_default: true,
        },
        {},
      );
      await api.updateMethod("method-1", { is_default: false }, {});
      await api.correctPayoutDetails(
        {
          account_number: "1234567890",
          account_name: "Somchai",
          bank_name: "Krungthai",
        },
        {},
      );
      await api.submitBankTransfer(
        {
          accountName: "Kunanon Jarat",
          accountNumber: "0891234567",
          amountNet: 500,
          bankName: "PromptPay",
        },
        "idem-123",
        {},
      );

      expect(client.post.mock.calls[0]).toHaveLength(2);
      expect(client.patch.mock.calls[0]).toHaveLength(2);
      expect(client.patch.mock.calls[1]).toHaveLength(2);
      expect(client.post.mock.calls[1][2]).toEqual({
        "Idempotency-Key": "idem-123",
      });
    });

    it("requestManual > given extra headers > merges them after the Idempotency-Key", async () => {
      const client = createBaseClient();
      client.post.mockResolvedValueOnce({
        success: true,
        data: { _id: "manual-1", status: "pending", currency: "USDT" },
      });
      const api = createWithdrawApi(client);
      const address = `0x${"c".repeat(40)}`;

      await api.requestManual(
        { address, amount: 12, currency: "USDT" },
        "manual-idem-123",
        integrityHeaders,
      );

      expect(client.post).toHaveBeenCalledWith(
        "/withdraw/request-manual",
        { address, amount: 12, currency: "USDT" },
        { "Idempotency-Key": "manual-idem-123", ...integrityHeaders },
      );
    });

    it("requestManual > given empty extra headers > sends only the Idempotency-Key", async () => {
      const client = createBaseClient();
      client.post.mockResolvedValueOnce({
        success: true,
        data: { _id: "manual-1", status: "pending", currency: "USDT" },
      });
      const api = createWithdrawApi(client);

      await api.requestManual(
        { address: `0x${"c".repeat(40)}`, amount: 12, currency: "USDT" },
        "manual-idem-123",
        {},
      );

      expect(client.post.mock.calls[0][2]).toEqual({
        "Idempotency-Key": "manual-idem-123",
      });
    });
  });

  it("submitBankTransfer > given includeMyCashback true > posts include_mycashback true (#1159)", async () => {
    const client = createBaseClient();
    const api = createWithdrawApi(client);

    await api.submitBankTransfer(
      {
        accountName: "Kunanon Jarat",
        accountNumber: "0891234567",
        amountNet: 80,
        bankName: "PromptPay",
        includeMyCashback: true,
      },
      "idem-mcb-on",
    );

    expect(client.post).toHaveBeenCalledWith(
      "/withdraw/bank-transfer",
      expect.objectContaining({ include_mycashback: true, amount_net: 80 }),
      { "Idempotency-Key": "idem-mcb-on" },
    );
  });

  it("submitBankTransfer > given missing idempotency key > throws before post", async () => {
    const client = createBaseClient();
    const api = createWithdrawApi(client);

    await expect(
      api.submitBankTransfer(
        {
          accountName: "A",
          accountNumber: "1",
          amountNet: 100,
          bankName: "Bank",
        },
        "",
      ),
    ).rejects.toThrow(/Idempotency-Key/);
    expect(client.post).not.toHaveBeenCalled();
  });

  it("submitBankTransfer > given non-positive amount > throws before post", async () => {
    const client = createBaseClient();
    const api = createWithdrawApi(client);

    await expect(
      api.submitBankTransfer(
        {
          accountName: "A",
          accountNumber: "1",
          amountNet: 0,
          bankName: "Bank",
        },
        "idem-123",
      ),
    ).rejects.toThrow(/positive amount/);
    expect(client.post).not.toHaveBeenCalled();
  });

  it("submitBankTransfer > given blank bank fields > throws before post", async () => {
    const client = createBaseClient();
    const api = createWithdrawApi(client);

    await expect(
      api.submitBankTransfer(
        {
          accountName: "  ",
          accountNumber: "1",
          amountNet: 100,
          bankName: "Bank",
        },
        "idem-123",
      ),
    ).rejects.toThrow(/account name, number, and bank/);
    expect(client.post).not.toHaveBeenCalled();
  });

  it.each(["USDT", "USDC", "cUSD"] as const)(
    "requestManual > given %s > posts /withdraw/request-manual and normalizes confirmation",
    async (currency) => {
      const client = createBaseClient();
      client.post.mockResolvedValueOnce({
        success: true,
        data: { _id: "manual-1", status: "pending", currency },
      });
      const api = createWithdrawApi(client);
      const address = `0x${"a".repeat(40)}`;

      const confirmation = await api.requestManual(
        {
          address,
          amount: 25.5,
          currency,
        },
        "manual-idem-123",
      );

      expect(client.post).toHaveBeenCalledWith(
        "/withdraw/request-manual",
        {
          address,
          amount: 25.5,
          currency,
        },
        { "Idempotency-Key": "manual-idem-123" },
      );
      expect(confirmation).toEqual({
        status: "success",
        data: { _id: "manual-1", status: "pending", currency },
        reused: false,
      });
    },
  );

  it("requestManual > given an invalid address > throws before post", async () => {
    const client = createBaseClient();
    const api = createWithdrawApi(client);

    await expect(
      api.requestManual(
        {
          address: "not-an-address",
          amount: 10,
          currency: "cUSD",
        },
        "manual-idem-123",
      ),
    ).rejects.toThrow(/address/i);
    expect(client.post).not.toHaveBeenCalled();
  });

  it("requestManual > given a non-positive amount > throws before post", async () => {
    const client = createBaseClient();
    const api = createWithdrawApi(client);

    await expect(
      api.requestManual(
        {
          address: `0x${"b".repeat(40)}`,
          amount: 0,
          currency: "USDT",
        },
        "manual-idem-123",
      ),
    ).rejects.toThrow(/positive amount/);
    expect(client.post).not.toHaveBeenCalled();
  });

  it("requestManual > given a missing command key > throws before post", async () => {
    const client = createBaseClient();
    const api = createWithdrawApi(client);

    await expect(
      api.requestManual(
        {
          address: `0x${"b".repeat(40)}`,
          amount: 10,
          currency: "USDT",
        },
        "",
      ),
    ).rejects.toThrow(/Idempotency-Key/);
    expect(client.post).not.toHaveBeenCalled();
  });
});
