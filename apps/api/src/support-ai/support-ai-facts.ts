import { bangkokDayKey } from 'src/utils/bangkok-day';
import {
  formatSupportHoursWindow,
  isWithinSupportHours,
  type SupportHours,
} from 'src/support-inbox/support-hours';

/**
 * The numbers that change, and the app problems the team already knows
 * about, for the inbox AI (stage 3, drafts first). Pure: the caller passes
 * the support hours and the clock.
 *
 * Every value here was given by the owner (L) and carries the Bangkok day it
 * was last confirmed. A value older than `FACT_STALE_AFTER_DAYS` comes back
 * with `stale: true`, and the AI's instructions then add a line asking staff
 * to check it in the admin before the reply is sent. A monthly value (the
 * quest prizes) is only given in the month it was confirmed.
 *
 * To change a value: edit it here, set its `confirmed_on` to the day the
 * owner confirmed it, and update the re-check list in the support pack. The
 * review of that change is the record of who changed a customer-facing
 * number and when.
 */

export const FACT_STALE_AFTER_DAYS = 90;

export type SupportFactKey =
  | 'withdraw-min'
  | 'withdraw-fee'
  | 'withdraw-time'
  | 'missing-order-form'
  | 'claim-window'
  | 'referral-bonus'
  | 'approval-time'
  | 'quest-prize';

type FactSource = {
  key: SupportFactKey;
  /** The words to give the customer, in the shape the owner wants. */
  value: string;
  /** Bangkok day, YYYY-MM-DD. */
  confirmed_on: string;
  monthly?: true;
};

/** Values as confirmed by the owner. Mirrors the pack's re-check list. */
export const SUPPORT_FACTS: readonly FactSource[] = [
  {
    key: 'withdraw-min',
    value: '50 บาทต่อครั้ง',
    confirmed_on: '2026-10-28',
  },
  {
    key: 'withdraw-fee',
    value: '20 บาทต่อครั้ง เท่ากันทุกยอด (หักจากยอดเงินใน GoGoCash)',
    confirmed_on: '2026-10-28',
  },
  {
    key: 'withdraw-time',
    value: 'ภายใน 3–5 วันทำการ',
    confirmed_on: '2026-12-01',
  },
  {
    key: 'missing-order-form',
    value: 'https://forms.gle/1d9WzmADZPuRwxtf7',
    confirmed_on: '2026-12-01',
  },
  {
    key: 'claim-window',
    value: '90 วันนับจากวันที่สั่งซื้อ',
    confirmed_on: '2026-07-07',
  },
  {
    key: 'referral-bonus',
    value: '15% ของเงินคืนที่เพื่อนได้รับ',
    confirmed_on: '2026-09-10',
  },
  {
    key: 'approval-time',
    value: 'Shopee ประมาณ 105 วัน ไม่รวมเดือนที่สั่งซื้อ (60 + 45); Lazada มักเร็วที่สุด',
    confirmed_on: '2026-07-12',
  },
  {
    key: 'quest-prize',
    value: '5 รางวัล รวม 3,000 บาท (1,200 / 800 / 500 / 300 / 200)',
    confirmed_on: '2026-09-02',
    monthly: true,
  },
];

export type KnownIssue = {
  id: string;
  title: string;
  /** What to tell the customer to do instead. */
  workaround: string;
  active: boolean;
  /** Where the team tracks it, for staff; never shown to the customer. */
  tracked_in: string | null;
};

/** App problems the team knows about. Set `active: false` once fixed. */
export const KNOWN_ISSUES: readonly KnownIssue[] = [
  {
    id: 'mini-app-withdraw-freeze',
    title: 'ปุ่มถอนเงินค้างใน LINE mini app',
    workaround: 'ให้ถอนเงินผ่านแอป GoGoCash ในโทรศัพท์แทน ยอดเงินเดียวกัน',
    active: true,
    tracked_in: '#5923',
  },
  {
    id: 'in-app-missing-order-form',
    title: 'ฟอร์มแจ้งออเดอร์ไม่เข้าในแอปใช้ไม่ได้กับลูกค้าบางคน',
    workaround:
      'ถ้าฟอร์มในแอปส่งไม่ได้ ให้ส่งผ่านลิงก์ https://forms.gle/1d9WzmADZPuRwxtf7',
    active: true,
    tracked_in: null,
  },
];

export type AiFact = {
  key: SupportFactKey;
  value: string;
  confirmed_on: string;
  stale: boolean;
};

export type AiFacts = {
  today: string;
  facts: AiFact[];
  /** Monthly values not confirmed for this month: do not quote them. */
  not_confirmed: SupportFactKey[];
  support_hours: { window_th: string; open_now: boolean } | null;
};

const DAY_MS = 24 * 60 * 60 * 1000;

function daysBetween(fromDay: string, toDay: string): number {
  return Math.round(
    (Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) /
      DAY_MS,
  );
}

export function aiFacts(
  now: Date,
  hours: SupportHours | null,
  facts: readonly FactSource[] = SUPPORT_FACTS,
): AiFacts {
  const today = bangkokDayKey(now);
  const out: AiFact[] = [];
  const notConfirmed: SupportFactKey[] = [];
  for (const f of facts) {
    if (f.monthly && f.confirmed_on.slice(0, 7) !== today.slice(0, 7)) {
      notConfirmed.push(f.key);
      continue;
    }
    out.push({
      key: f.key,
      value: f.value,
      confirmed_on: f.confirmed_on,
      stale: daysBetween(f.confirmed_on, today) > FACT_STALE_AFTER_DAYS,
    });
  }
  return {
    today,
    facts: out,
    not_confirmed: notConfirmed,
    support_hours: hours
      ? {
          window_th: formatSupportHoursWindow(hours, 'th'),
          open_now: isWithinSupportHours(hours, now),
        }
      : null,
  };
}

/** Active issues only, without the staff tracking reference. */
export function aiKnownIssues(
  issues: readonly KnownIssue[] = KNOWN_ISSUES,
): Array<Pick<KnownIssue, 'id' | 'title' | 'workaround'>> {
  return issues
    .filter((i) => i.active)
    .map(({ id, title, workaround }) => ({ id, title, workaround }));
}
