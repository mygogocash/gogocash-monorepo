import { redirect } from "next/navigation";
import type { Metadata } from "next";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Sign in | GoGoCash Admin",
  description: "Admins join by invite only. Sign in to GoGoCash Admin.",
};

/**
 * /signup was a TailAdmin template leftover. Admins join by invite only
 * (owner, 28 Oct 2026 / #4333), so a visit lands on sign in.
 */
export default async function SignUpRemoved(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  redirect("/signin");
}
