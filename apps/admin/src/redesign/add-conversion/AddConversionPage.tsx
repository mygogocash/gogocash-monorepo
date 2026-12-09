import PageHeader from "../PageHeader";
import { ButtonLink } from "../ui/Button";
import PageContainer from "../ui/PageContainer";

const CARD =
  "rounded-ggc-xl border-ggc-line bg-ggc-surface flex flex-col items-start gap-3 border px-5 py-5";

/**
 * Conversions › All conversions › Add conversion, switched off (#3114 S1,
 * owner decision 2 Oct 2026, epic #3127). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=add-conversion on `/conversion/add`.
 *
 * Orders come only from partner records: POST /admin/add-conversion answers
 * 410 ADD_CONVERSION_FROZEN, and nothing in the admin links here. The route
 * stays so an old bookmark explains the change instead of a 404. No request
 * is sent and no role sees anything more.
 */
export default function AddConversionPage() {
  return (
    <PageContainer width="wide">
      <PageHeader
        title="Add conversion"
        icon="grid"
        subtitle="Kept only so old bookmarks still open. Nothing in the admin links here."
      />
      <section aria-labelledby="add-conversion-off" className={CARD}>
        <h2
          id="add-conversion-off"
          className="text-ggc-card-title text-ggc-ink m-0 font-bold"
        >
          Adding conversions by hand is switched off
        </h2>
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          Orders come only from partner records. To pay a member by hand, give
          them a reward instead.
        </p>
        <ButtonLink href="/reward" variant="secondary">
          Give rewards
        </ButtonLink>
      </section>
    </PageContainer>
  );
}
