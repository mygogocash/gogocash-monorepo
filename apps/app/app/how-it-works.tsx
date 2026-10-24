import { HowItWorksScreen } from "@mobile/howItWorks/HowItWorksScreen";
import { RouteHead } from "@mobile/web/RouteHead";
import { pageMetadata } from "@mobile/web/staticMetadata";

const COPY = {
  title: "How GoGoCash works: cashback in 3 steps | GoGoCash",
  description:
    "Pick a store in GoGoCash, tap Shop now and buy as usual, then watch your cashback land and withdraw it. The same three steps work at every store.",
};

export const generateMetadata = () => pageMetadata("/how-it-works", COPY);

/**
 * "How GoGoCash works" (design C1). Reachable by URL at any time; the ways in
 * (FAQs, the store page, the last onboarding card) are behind `how-it-works-v1`.
 */
export default function HowItWorksRoute() {
  return (
    <>
      <RouteHead webPath="/how-it-works" {...COPY} />
      <HowItWorksScreen />
    </>
  );
}
