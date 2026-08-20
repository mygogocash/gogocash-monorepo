"use client";

import { usePermissions } from "@/hooks/usePermissions";
import { formatAdminScopeLabel } from "@/lib/rbac/geoScope";

export default function AdminScopeChip() {
  const { scope, countrySet } = usePermissions();
  const label = formatAdminScopeLabel({ scope, countrySet });

  return (
    <span
      className="hidden max-w-[16rem] truncate rounded-full border border-gray-200 bg-gray-50 px-2.5 py-1 text-xs font-medium text-gray-600 sm:inline-flex dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300"
      title={label}
    >
      {label}
    </span>
  );
}
