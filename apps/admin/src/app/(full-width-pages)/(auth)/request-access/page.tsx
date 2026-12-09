import type { Metadata } from "next";

import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import RequestAccessPage from "@/redesign/auth/RequestAccessPage";

export const metadata: Metadata = {
  title: "Request access | GoGoCash Admin",
  description: "Request GoGoCash Admin access with your Google account.",
};

export default async function RequestAccessRoute(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  return <RequestAccessPage />;
}
