import type { ReactNode } from "react";

/** Card surface shared by every block on the brand page. */
export const CARD_CLASS =
  "relative rounded-2xl border border-gray-200 bg-white p-5 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]";

export function CardTitle({ children }: { children: ReactNode }) {
  return (
    <h4 className="text-head-md font-semibold text-gray-900 dark:text-white">
      {children}
    </h4>
  );
}

export function CardDescription({ children }: { children: ReactNode }) {
  return (
    <p className="text-head-md-desc mt-1 text-gray-600 dark:text-gray-400">
      {children}
    </p>
  );
}

/** Label + value, the read-only field used across the page. */
export function Field({
  label,
  children,
  help,
  wide = false,
}: {
  label: string;
  children: ReactNode;
  help?: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className={wide ? "sm:col-span-2" : undefined}>
      <p className="text-head-sm-desc font-medium tracking-wide text-gray-600 uppercase dark:text-gray-400">
        {label}
      </p>
      <div className="text-head-sm mt-0.5 text-gray-900 dark:text-white">
        {children}
      </div>
      {help ? (
        <p className="text-head-sm-desc mt-0.5 text-gray-600 dark:text-gray-400">
          {help}
        </p>
      ) : null}
    </div>
  );
}

export function Chip({ children }: { children: ReactNode }) {
  return (
    <span className="text-head-sm-desc rounded-md bg-gray-100 px-2 py-0.5 font-medium text-gray-800 dark:bg-white/[0.06] dark:text-gray-300">
      {children}
    </span>
  );
}

/** Nest's error body carries `message` as a string or a list of strings. */
export function saveErrorMessage(error: unknown): string {
  const data = (error as { response?: { data?: { message?: unknown } } })
    ?.response?.data;
  const message = data?.message;
  if (Array.isArray(message)) return message.join(" ");
  if (typeof message === "string" && message.trim()) return message;
  return "Could not save. Please try again.";
}
