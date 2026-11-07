/**
 * The Platform dashboard's own line icons, path for path from the approved
 * board (Dashboard.dc.html, tab 7): the task tiles and the change arrows. The
 * frame's set (`FrameIcon`) has the rest. Same 24px grid and round caps.
 */
export const DASHBOARD_ICON_PATHS = {
  alert: "M12 4 2.5 20h19zM12 10v4.5M12 17.5h.01",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
  money:
    "M3 7a2 2 0 0 1 2-2h13v4M3 7v11a2 2 0 0 0 2 2h15V9H5a2 2 0 0 1-2-2zM16 14.5h.01",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4M8.5 11h5",
  pause: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM10 9v6M14 9v6",
  bank: "M3 9.5 12 4l9 5.5M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18",
  up: "M7 17 17 7M9 7h8v8",
  down: "M7 7l10 10M17 9v8H9",
  flat: "M5 12h14",
} as const;

export type DashboardIconName = keyof typeof DASHBOARD_ICON_PATHS;

export function DashboardIcon({
  name,
  size = 18,
  strokeWidth = 1.75,
  className,
}: {
  name: DashboardIconName;
  size?: number;
  strokeWidth?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d={DASHBOARD_ICON_PATHS[name]} />
    </svg>
  );
}
