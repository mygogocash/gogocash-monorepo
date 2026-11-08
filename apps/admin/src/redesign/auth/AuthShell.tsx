"use client";

import type { ReactNode } from "react";

import AdminBrandMark from "@/components/common/AdminBrandMark";

import { useDocumentTitle } from "../frame/documentTitle";

type Props = {
  /** The page's one H1, in sentence case. */
  title: string;
  /** One short supporting sentence under the title. */
  subtitle: string;
  children: ReactNode;
};

/**
 * Shared shell for redesign page 81 (Sign in pages): logo, title, subtitle,
 * then the form or status. No frame — these pages sit outside the admin menu,
 * so the shell is the page's own <main> landmark (#5708, the agent contract).
 */
export default function AuthShell({ title, subtitle, children }: Props) {
  useDocumentTitle(title);
  return (
    <main className="font-ggc flex w-full flex-1 flex-col items-center justify-center px-4 py-8 sm:px-6">
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center pt-6 sm:pt-8">
        <div className="w-full text-center">
          <div className="mb-6 flex justify-center sm:mb-8">
            <AdminBrandMark
              showLabel={false}
              markAlt="GoGoCash"
              markClassName="h-12 w-12 sm:h-14 sm:w-14"
            />
          </div>
          <div className="mb-6 sm:mb-8">
            <h1 className="text-ggc-page-title text-ggc-ink m-0 font-bold">
              {title}
            </h1>
            <p className="text-ggc-body text-ggc-ink-muted m-0 mt-2">
              {subtitle}
            </p>
          </div>
          {children}
        </div>
      </div>
    </main>
  );
}
