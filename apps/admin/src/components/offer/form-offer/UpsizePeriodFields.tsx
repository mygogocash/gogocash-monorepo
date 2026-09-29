import DatePicker from "../../form/date-picker";
import TimeFieldHM from "../../form/input/TimeFieldHM";
import { CASHBACK_READONLY_VALUE, formatUpsizePeriod } from "./formOfferUi";
import type { OfferFormModel } from "./useOfferForm";

/** Upsize promo start / end date and time. */
export function UpsizePeriodFields({ model }: { model: OfferFormModel }) {
  const { form, setForm, isLoading, editingUpsize } = model;
  return (
    <div className="mt-3">
      <p className="mb-1.5 text-sm font-medium text-gray-800 dark:text-gray-200">
        Upsize period
      </p>
      {editingUpsize ? (
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex flex-1 items-center gap-2">
            <div className="min-w-0 flex-1">
              <DatePicker
                id="offer-upsize-start"
                placeholder="Start Date"
                ariaLabel="Start Date"
                name="upsize_start_date"
                clearable
                maxDate={form.upsize_end_date ?? undefined}
                onValueChange={(next) =>
                  setForm({
                    ...form,
                    upsize_start_date: next || null,
                  })
                }
                defaultDate={form.upsize_start_date ?? ""}
                disabled={isLoading}
              />
            </div>
            <TimeFieldHM
              ariaLabel="Start time"
              value={form.upsize_start_time ?? ""}
              onChange={(next) =>
                setForm({
                  ...form,
                  upsize_start_time: next || null,
                })
              }
              disabled={isLoading}
            />
          </div>
          <span className="text-sm text-gray-500 dark:text-gray-400">to</span>
          <div className="flex flex-1 items-center gap-2">
            <div className="min-w-0 flex-1">
              <DatePicker
                id="offer-upsize-end"
                placeholder="End Date"
                ariaLabel="End Date"
                name="upsize_end_date"
                clearable
                minDate={form.upsize_start_date ?? undefined}
                onValueChange={(next) =>
                  setForm({
                    ...form,
                    upsize_end_date: next || null,
                  })
                }
                defaultDate={form.upsize_end_date ?? ""}
                disabled={isLoading}
              />
            </div>
            <TimeFieldHM
              ariaLabel="End time"
              value={form.upsize_end_time ?? ""}
              onChange={(next) =>
                setForm({
                  ...form,
                  upsize_end_time: next || null,
                })
              }
              disabled={isLoading}
            />
          </div>
        </div>
      ) : (
        <p className={CASHBACK_READONLY_VALUE}>
          {formatUpsizePeriod(
            form.upsize_start_date,
            form.upsize_start_time,
            form.upsize_end_date,
            form.upsize_end_time,
          )}
        </p>
      )}
    </div>
  );
}
