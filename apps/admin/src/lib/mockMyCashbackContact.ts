/**
 * Local-only MyCashback contacts for admin mock mode.
 * Phones are offset from GoGoCash `users.mobile` so pasting the profile
 * number cannot accidentally match a MyCashback row.
 */
export const MOCK_CLAIM_OTP = "123456";

export function mockMyCashbackPhoneE164(indexZeroBased: number): string {
  return `+669${String(10000000 + indexZeroBased).slice(-8)}`;
}

export function mockMyCashbackContactForUserId(
  userId: string,
): { email: string; phone: string } | null {
  const match = /^u(\d+)$/i.exec(userId.trim());
  if (!match) return null;
  const n = Number(match[1]);
  return {
    email: `mcb_${n}@example.com`,
    phone: mockMyCashbackPhoneE164(n - 1),
  };
}

/** National `0812345678` and E.164 `+66812345678` compare equal. */
export function mockPhoneMatchKey(value: string): string {
  const digits = value.replace(/\D/g, "");
  if (digits.length === 10 && digits.startsWith("0")) {
    return `66${digits.slice(1)}`;
  }
  if (digits.startsWith("66")) return digits;
  return digits;
}
