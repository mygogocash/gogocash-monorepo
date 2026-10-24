import { CustomerFaqsScreen } from "@mobile/screens/CustomerFaqsScreen";
import { pageMetadata } from "@mobile/web/staticMetadata";

export const generateMetadata = () =>
  pageMetadata("/faqs", {
    title: "Cashback FAQs | GoGoCash",
    description:
      "Answers about earning cashback, claiming it, invites, GoGoPass and withdrawals on GoGoCash, plus how to reach our team on LINE.",
  });

export default function FaqsRoute() {
  return <CustomerFaqsScreen />;
}
