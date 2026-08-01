import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";

import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import {
  resolveMobileSessionIdentity,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import { hasUsableMobileSessionToken } from "@mobile/auth/sessionValidity";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import {
  createWithdrawApi,
  unwrapWithdrawMethodRecord,
  unwrapWithdrawMethodRecords,
} from "@mobile/withdraw/api";
import {
  buildFixturePayoutMethods,
  mapWithdrawMethodRecordToPayoutMethod,
  mergePayoutMethodSave,
  parseAccountNumberForApi,
  parsePayoutAccountForApi,
  resolveBankCode,
  type PayoutMethod,
  type PayoutMethodDraft,
} from "@mobile/withdraw/payoutMethodModel";
import {
  resolvePayoutMethodsQueryKey,
  resolvePayoutMethodsSessionScope,
} from "@mobile/withdraw/payoutMethodsQueryKey";

export type PayoutMethodsStatus = "disabled" | "empty" | "error" | "loading" | "ready";

export type UsePayoutMethodsResult = {
  findMethodById: (id: string) => PayoutMethod | undefined;
  methods: readonly PayoutMethod[];
  saveMethod: (draft: PayoutMethodDraft, existingId?: string) => Promise<PayoutMethod>;
  status: PayoutMethodsStatus;
};

async function fetchPayoutMethods(
  apiUrl: string,
  requestIdentity: MobileSessionIdentity,
): Promise<PayoutMethod[]> {
  const client = await getSharedMobileApiClient(apiUrl);
  if (!client) {
    throw new Error("No mobile session store is available.");
  }
  const withdrawApi = createWithdrawApi(client, requestIdentity);
  const records = unwrapWithdrawMethodRecords(await withdrawApi.listMethods());
  return records.map(mapWithdrawMethodRecordToPayoutMethod);
}

export function usePayoutMethods(): UsePayoutMethodsResult {
  const env = useMemo(() => getMobileEnv(), []);
  const session = useMobileSessionSnapshot();
  const queryClient = useQueryClient();
  const requestIdentity = useMemo(
    () => resolveMobileSessionIdentity(session),
    [session?._id, session?.access_token],
  );
  const sessionScope = resolvePayoutMethodsSessionScope(session);
  const queryKey = resolvePayoutMethodsQueryKey(env.apiUrl ?? "", sessionScope);
  const isAuthed = hasUsableMobileSessionToken(session, env.accountDataSource);
  const useBackend =
    env.accountDataSource === "backend" &&
    Boolean(env.apiUrl) &&
    isAuthed &&
    Boolean(requestIdentity) &&
    sessionScope !== "anon";

  const useFixtures =
    env.accountDataSource === "fixtures" || env.accountDataSource === "disabled";

  const query = useQuery({
    queryKey,
    enabled: useBackend,
    queryFn: () => fetchPayoutMethods(env.apiUrl!, requestIdentity!),
    initialData: useFixtures ? buildFixturePayoutMethods() : undefined,
    staleTime: 60_000,
  });

  const methods = useFixtures
    ? (query.data ?? buildFixturePayoutMethods())
    : (query.data ?? []);

  const mutation = useMutation({
    mutationFn: async ({
      draft,
      existingId,
    }: {
      draft: PayoutMethodDraft;
      existingId?: string;
    }) => {
      const current =
        queryClient.getQueryData<PayoutMethod[]>(queryKey) ??
        (useBackend ? [] : buildFixturePayoutMethods());

      if (useFixtures) {
        const { methods: nextMethods, saved } = mergePayoutMethodSave(current, draft, existingId);
        queryClient.setQueryData(queryKey, nextMethods);
        return saved;
      }

      if (!useBackend || !requestIdentity) {
        throw new Error("The signed-in account changed before saving the payout method.");
      }

      // Nest /withdraw/methods only accepts digit account numbers. MiniPay
      // crypto addresses stay session-local in the query cache (#951).
      if (draft.type === "crypto") {
        const accountNo = parsePayoutAccountForApi(draft.accountNo, "crypto");
        const { methods: nextMethods, saved } = mergePayoutMethodSave(
          current,
          { ...draft, accountNo },
          existingId,
        );
        queryClient.setQueryData(queryKey, nextMethods);
        return saved;
      }

      const client = await getSharedMobileApiClient(env.apiUrl!);
      if (!client) {
        throw new Error("No mobile session store is available.");
      }
      const withdrawApi = createWithdrawApi(client, requestIdentity);
      const payload = {
        account_name: draft.accountName.trim(),
        account_no: parseAccountNumberForApi(draft.accountNo),
        bank_name: draft.bankName.trim(),
        bank_code: resolveBankCode(draft.bankName),
        is_default: draft.isDefault,
      };

      const response = existingId
        ? await withdrawApi.updateMethod(existingId, payload)
        : await withdrawApi.createMethod(payload);

      // Edit (PATCH) historically returned the bare record while create wrapped
      // it in `{ data }`; tolerate either so the save doesn't throw on a write
      // that already landed on the user's bank details.
      const saved = mapWithdrawMethodRecordToPayoutMethod(
        unwrapWithdrawMethodRecord(response),
      );
      const { methods: nextMethods } = mergePayoutMethodSave(current, saved, existingId);
      queryClient.setQueryData(queryKey, nextMethods);
      return saved;
    },
  });

  const saveMethod = useCallback(
    async (draft: PayoutMethodDraft, existingId?: string) => {
      return mutation.mutateAsync({ draft, existingId });
    },
    [mutation],
  );

  const findMethodById = useCallback(
    (id: string) => methods.find((method) => method.id === id),
    [methods],
  );

  const status: PayoutMethodsStatus = useMemo(() => {
    if (env.accountDataSource === "disabled") {
      return "disabled";
    }
    if (useBackend && query.isLoading) {
      return "loading";
    }
    if (useBackend && query.isError) {
      return "error";
    }
    if (methods.length === 0) {
      return "empty";
    }
    return "ready";
  }, [env.accountDataSource, methods.length, query.isError, query.isLoading, useBackend]);

  return {
    findMethodById,
    methods,
    saveMethod,
    status,
  };
}

export {
  buildFixturePayoutMethods,
  mapWithdrawMethodRecordToPayoutMethod,
  maskAccountNumber,
  mergePayoutMethodSave,
  type PayoutMethod,
  type PayoutMethodDraft,
} from "@mobile/withdraw/payoutMethodModel";
