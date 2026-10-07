import { Metadata } from "next";
import { Suspense } from "react";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import OpsSearchClient from "@/components/search/OpsSearchClient";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Find order | GoGoCash Admin",
};

/**
 * #3132 / #3127 H1 — linked results for the header search box.
 * Read-only; layout stays minimal until the owner finishes screen design.
 * Query string is read on the client (`useSearchParams`) so this route stays
 * static-export safe.
 */
export default async function OpsSearchPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Find order"
        items={[
          { label: "Home", href: "/dashboard" },
          { label: "Find order" },
        ]}
      />
      <div className="mt-6">
        <Suspense
          fallback={
            <p className="text-sm text-gray-500 dark:text-gray-400">
              Loading…
            </p>
          }
        >
          <OpsSearchClient />
        </Suspense>
      </div>
    </div>
  );
}
