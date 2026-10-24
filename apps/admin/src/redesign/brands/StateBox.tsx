import type { ReactNode } from "react";

import { FrameIcon, type FrameIconName } from "../frame/frameIcons";

/**
 * The Brands states board's dashed box: an icon, one bold line, a short
 * explanation and at most one action. Used for "no results" and "could not
 * be loaded"; the list's own frames and filters stay in place around it.
 */
export default function StateBox({
  icon,
  title,
  children,
  action,
  alert = false,
}: {
  icon: FrameIconName;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  /** Announce it, for a load that failed. */
  alert?: boolean;
}) {
  return (
    <div
      role={alert ? "alert" : undefined}
      className="rounded-ggc-xl border-ggc-line-strong flex flex-col items-center gap-2 border border-dashed px-6 py-10 text-center"
    >
      <FrameIcon name={icon} size={24} className="text-ggc-ink-muted" />
      <p className="text-ggc-body text-ggc-ink m-0 font-bold">{title}</p>
      {children ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0 max-w-[400px]">
          {children}
        </p>
      ) : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}
