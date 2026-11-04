import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  LAST_PAGE_COOKIE,
  isLastPageResumeOn,
  resumeAdminPath,
} from "@/lib/lastAdminPage";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export default async function AdminRootPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // The live build never reads the cookie, so this page stays static there.
  if (isLastPageResumeOn()) {
    // Next decodes the cookie value.
    const saved = (await cookies()).get(LAST_PAGE_COOKIE)?.value;
    redirect(resumeAdminPath(saved));
  }
  redirect("/dashboard");
}
