import client from "@/lib/axios/client";

export type AdminMyCashbackClaimChannel = "email" | "phone";

export type AdminMyCashbackClaimRequestResult = {
  success: true;
  message: string;
};

export type AdminMyCashbackClaimVerifyResult = {
  success: true;
  linked: string[];
  conflicted: string[];
  alreadyLinked: string[];
};

export async function requestAdminMyCashbackClaim(params: {
  userId: string;
  channel: AdminMyCashbackClaimChannel;
  target: string;
}): Promise<AdminMyCashbackClaimRequestResult> {
  const res = await client.post<AdminMyCashbackClaimRequestResult>(
    "/admin/mycashback-claim/request",
    params,
  );
  return res.data;
}

export async function verifyAdminMyCashbackClaim(params: {
  userId: string;
  channel: AdminMyCashbackClaimChannel;
  target: string;
  code: string;
}): Promise<AdminMyCashbackClaimVerifyResult> {
  const res = await client.post<AdminMyCashbackClaimVerifyResult>(
    "/admin/mycashback-claim/verify",
    params,
  );
  return res.data;
}
