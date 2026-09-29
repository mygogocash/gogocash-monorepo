import Button from "../../ui/button/Button";
import type { OfferFormModel } from "./useOfferForm";

/** Title, editing hint and Close button in the form header. */
export function FormOfferHeader({ model }: { model: OfferFormModel }) {
  const { setOpenModal, form, isLoading, offer } = model;
  return (
    <div className="flex w-full flex-col gap-4 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
      <div className="min-w-0 space-y-3">
        <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          {offer ? (
            <>
              <h3
                className="max-w-full truncate text-[32px] font-semibold tracking-tight text-gray-900 dark:text-white"
                title={
                  form.offer_name_display?.trim() ||
                  offer.offer_name ||
                  offer._id
                }
              >
                {form.offer_name_display?.trim() ||
                  offer.offer_name ||
                  offer._id}
              </h3>
              <span className="rounded-full border border-gray-200 bg-gray-50 px-3 py-0.5 text-base font-medium text-gray-800 dark:border-gray-600 dark:bg-white/[0.02] dark:text-gray-200">
                Edit offer
              </span>
            </>
          ) : (
            <h3 className="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
              Edit offer
            </h3>
          )}
        </div>
        <p className="max-w-2xl text-sm leading-snug text-pretty text-gray-500 dark:text-gray-400">
          <span className="font-semibold text-gray-900 dark:text-white">
            You edit
          </span>{" "}
          names, caps, tracking links, images, and display tags.{" "}
          <span className="font-semibold text-gray-900 dark:text-white">
            Grey / reference blocks
          </span>{" "}
          show partner feed data (not saved from this screen).
        </p>
        <div className="flex flex-wrap gap-2">
          <span className="inline-flex items-center rounded-md bg-emerald-500/15 px-2 py-1 text-[11px] font-semibold tracking-wide text-emerald-800 uppercase dark:bg-emerald-500/20 dark:text-emerald-200">
            Editable fields below
          </span>
          <span className="inline-flex items-center rounded-md bg-gray-500/10 px-2 py-1 text-[11px] font-semibold tracking-wide text-gray-600 uppercase dark:text-gray-400">
            Partner feed = read-only
          </span>
        </div>
      </div>
      <div className="xsm:flex-row xsm:justify-end flex w-full shrink-0 flex-col gap-2 sm:w-auto sm:items-center sm:gap-2">
        <Button
          className="xsm:w-auto min-h-11 w-full touch-manipulation"
          size="sm"
          variant="outline"
          type="button"
          onClick={() => setOpenModal(false)}
          disabled={isLoading}
        >
          Close
        </Button>
      </div>
    </div>
  );
}
