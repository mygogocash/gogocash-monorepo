import { useEffect, useRef } from "react";
import flatpickr from "flatpickr";
import "flatpickr/dist/flatpickr.css";
import { resolveDatePickerTimeOptions } from "@/lib/adminDateTimeFormat";
import Label from "./Label";
import { CalenderIcon, CloseIcon } from "../../icons";
import Hook = flatpickr.Options.Hook;
import DateOption = flatpickr.Options.DateOption;
import Instance = flatpickr.Instance;

type PropsType = {
  id: string;
  mode?: "single" | "multiple" | "range" | "time";
  onChange?: Hook | Hook[];
  onValueChange?: (value: string) => void;
  defaultDate?: DateOption;
  value?: DateOption;
  minDate?: DateOption;
  maxDate?: DateOption;
  enableTime?: boolean;
  dateFormat?: string;
  altFormat?: string;
  altInput?: boolean;
  staticPosition?: boolean;
  /** @deprecated Ignored when `enableTime` is true — datetime pickers always use 24-hour English format. */
  time_24hr?: boolean;
  minuteIncrement?: number;
  label?: string;
  hint?: string;
  placeholder?: string;
  className?: string;
  ariaLabel?: string;
  name?: string;
  disabled?: boolean;
  /** Marks the field required — renders a `*` marker on the label. */
  required?: boolean;
  /**
   * Renders a clear button while the field holds a value.
   *
   * Needed wherever the date is OPTIONAL. flatpickr replaces the native picker
   * with a read-only input, so without this there is no way back to "no date"
   * once one is picked — a popup given a start date could never return to
   * "starts immediately", and a filter could never be widened again. The native
   * `<input type="date">` these fields replace cleared with Backspace, so this
   * is restoring behaviour, not adding a feature.
   */
  clearable?: boolean;
  /**
   * Trailing-adornment scale, matching `CONTROL_HEIGHT` in
   * `scripts/control-system.mjs`: "L" for a 44px form field, "S" for the 36px
   * inline editors that sit inside a table cell or a definition list. It scales
   * the icons and the room reserved for them — it does NOT set the field's own
   * height, which stays with the caller's `className` so an existing screen
   * keeps the size it already shipped.
   */
  size?: "L" | "S";
};

/**
 * `clearOffset` and `inset` leave room for BOTH adornments: the calendar icon
 * sits at `iconOffset`, the clear button outboard of it, and `inset` is the
 * right padding that stops the value running underneath the pair. The clear
 * button's box stays 24px in both sizes even though its glyph shrinks — that is
 * the WCAG 2.5.8 minimum target, and the icon is decoration, not the target.
 */
const ADORNMENT = {
  L: {
    icon: "size-6",
    iconOffset: "right-3",
    clearOffset: "right-10",
    inset: " pr-[4.5rem]",
  },
  S: {
    icon: "size-4",
    iconOffset: "right-2",
    clearOffset: "right-7",
    inset: " pr-14",
  },
} as const;

const defaultInputClass =
  "h-11 w-full rounded-lg border appearance-none px-4 py-2.5 text-sm shadow-theme-xs placeholder:text-gray-400 focus:outline-hidden focus:ring-3 dark:bg-gray-900 dark:text-white/90 dark:placeholder:text-white/30 bg-transparent text-gray-800 border-gray-300 focus:border-brand-300 focus:ring-brand-500/20 dark:border-gray-700 dark:focus:border-brand-800";

export default function DatePicker({
  id,
  mode,
  onChange,
  onValueChange,
  label,
  defaultDate,
  value,
  minDate,
  maxDate,
  enableTime = false,
  dateFormat = "Y-m-d",
  altFormat,
  altInput = false,
  staticPosition,
  minuteIncrement = 5,
  placeholder,
  className,
  ariaLabel,
  name,
  hint,
  disabled = false,
  required = false,
  clearable = false,
  size = "L",
}: PropsType) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const pickerRef = useRef<Instance | null>(null);
  const onChangeRef = useRef<PropsType["onChange"]>(onChange);
  const onValueChangeRef = useRef<PropsType["onValueChange"]>(onValueChange);
  const initialDateRef = useRef<DateOption | undefined>(value ?? defaultDate);
  const { altFormat: resolvedAltFormat, time_24hr: resolvedTime24hr } =
    resolveDatePickerTimeOptions(enableTime, altFormat);

  useEffect(() => {
    onChangeRef.current = onChange;
    onValueChangeRef.current = onValueChange;
  }, [onChange, onValueChange]);

  useEffect(() => {
    if (!inputRef.current) return;
    inputRef.current.classList.remove("hidden");
    inputRef.current.style.removeProperty("display");
    const useStaticPosition = staticPosition ?? !enableTime;
    const decorateGeneratedCalendarInputs = (instance: Instance) => {
      const calendar = instance.calendarContainer;
      if (!calendar) return;

      calendar
        .querySelectorAll<HTMLInputElement>("input")
        .forEach((calendarInput, index) => {
          const generatedId = `${id}-calendar-input-${index}`;
          if (!calendarInput.id) {
            calendarInput.id = generatedId;
          }
          if (!calendarInput.name) {
            calendarInput.name = generatedId;
          }
        });
    };
    const keepCalendarInViewport = (instance: Instance) => {
      if (useStaticPosition) return;
      window.requestAnimationFrame(() => {
        const calendar = instance.calendarContainer;
        if (!calendar) return;
        const rect = calendar.getBoundingClientRect();
        const viewportPadding = 16;
        const maxBottom = window.innerHeight - viewportPadding;

        if (rect.bottom <= maxBottom && rect.top >= viewportPadding) return;

        const top = Math.max(
          viewportPadding,
          Math.min(
            rect.top,
            window.innerHeight - rect.height - viewportPadding,
          ),
        );
        calendar.style.top = `${window.scrollY + top}px`;
      });
    };

    const flatPickr = flatpickr(inputRef.current, {
      mode: mode || "single",
      /**
       * Keep the field typeable.
       *
       * flatpickr's default is a read-only input that can only be picked from.
       * Every field this component now backs replaced a native
       * `<input type="date">`, which an operator could type into — so leaving
       * the default would have quietly removed keyboard entry from a dozen
       * admin forms in exchange for a nicer calendar. A typed value commits on
       * blur or Enter, which is how flatpickr parses, not per keystroke.
       */
      allowInput: true,
      static: useStaticPosition,
      disableMobile: true,
      monthSelectorType: "static",
      enableTime,
      dateFormat,
      altFormat: resolvedAltFormat,
      altInput,
      time_24hr: resolvedTime24hr,
      minuteIncrement,
      defaultDate: initialDateRef.current,
      minDate,
      maxDate,
      clickOpens: !disabled,
      onReady: (_, __, instance) => {
        if (instance.altInput) {
          inputRef.current?.setAttribute("id", `${id}-value`);
          inputRef.current?.setAttribute("aria-hidden", "true");
          inputRef.current?.removeAttribute("aria-label");
          inputRef.current?.setAttribute("tabindex", "-1");
          if (inputRef.current) {
            inputRef.current.style.display = "none";
          }
          instance.altInput.setAttribute("id", id);
          instance.altInput.classList.remove("hidden");
          instance.altInput.style.removeProperty("display");
          instance.altInput.disabled = disabled;
          if (ariaLabel) {
            instance.altInput.setAttribute("aria-label", ariaLabel);
          }
        }
        decorateGeneratedCalendarInputs(instance);
        keepCalendarInViewport(instance);
      },
      onOpen: (_, __, instance) => {
        decorateGeneratedCalendarInputs(instance);
        keepCalendarInViewport(instance);
      },
      onMonthChange: (_, __, instance) => {
        decorateGeneratedCalendarInputs(instance);
        keepCalendarInViewport(instance);
      },
      onYearChange: (_, __, instance) => {
        decorateGeneratedCalendarInputs(instance);
        keepCalendarInViewport(instance);
      },
      onChange: (selectedDates, dateStr, instance) => {
        onValueChangeRef.current?.(dateStr);
        const handlers = onChangeRef.current;
        if (Array.isArray(handlers)) {
          handlers.forEach((handler) =>
            handler(selectedDates, dateStr, instance),
          );
        } else {
          handlers?.(selectedDates, dateStr, instance);
        }
      },
    });
    const instance = Array.isArray(flatPickr) ? flatPickr[0] : flatPickr;
    pickerRef.current = instance;

    /**
     * Commit a typed value on blur.
     *
     * flatpickr's own blur path calls `setDate(value, false)` — note the
     * `false`: it parses what was typed into its internal state but does NOT
     * fire its change hook, which is the only thing feeding `onValueChange`.
     * Left alone, an operator who types a date and clicks away sees the date
     * sitting in the field while the form still holds the old one, and the
     * save writes the old one. Enter already commits (flatpickr calls
     * `setDate(value, true)` on keyCode 13), so this makes blur agree with it.
     */
    const typedInput = instance.altInput ?? instance.input;
    const commitTypedValue = () => {
      instance.setDate(
        typedInput.value,
        true,
        instance.config.altInput
          ? instance.config.altFormat
          : instance.config.dateFormat,
      );
    };
    typedInput.addEventListener("blur", commitTypedValue);

    return () => {
      typedInput.removeEventListener("blur", commitTypedValue);
      pickerRef.current?.destroy();
      pickerRef.current = null;
    };
    // Deliberately NOT in these deps: `value`, `minDate`, `maxDate` and
    // `disabled`. flatpickr can take all four through its own API, and rebuilding
    // the picker to apply them destroys the input's current contents — so a
    // two-field range where picking "from" narrows "to"'s `minDate` would wipe
    // whatever the operator had already typed into "to", mid-keystroke. The
    // effects below push those four in instead. `defaultDate` is read once at
    // construction by definition, so it is read through a ref rather than
    // pinned as a dep.
  }, [
    altInput,
    ariaLabel,
    dateFormat,
    enableTime,
    id,
    minuteIncrement,
    mode,
    resolvedAltFormat,
    resolvedTime24hr,
    staticPosition,
  ]);

  /**
   * Push the controlled value in without firing the change hook — `false` as
   * the second argument. Triggering it here would feed the parent's own value
   * straight back to it as if the operator had picked it, which turns a
   * re-render into a phantom edit.
   */
  useEffect(() => {
    const picker = pickerRef.current;
    if (!picker || value === undefined) return;
    const format = picker.config.altInput
      ? picker.config.altFormat
      : picker.config.dateFormat;
    const current = (picker.altInput ?? picker.input).value;
    const next =
      value === "" ? "" : picker.formatDate(new Date(String(value)), format);
    if (current === next) return;
    picker.setDate(value as DateOption, false, format);
  }, [value]);

  useEffect(() => {
    pickerRef.current?.set("minDate", minDate ?? null);
  }, [minDate]);

  useEffect(() => {
    pickerRef.current?.set("maxDate", maxDate ?? null);
  }, [maxDate]);

  useEffect(() => {
    const picker = pickerRef.current;
    if (!picker) return;
    picker.set("clickOpens", !disabled);
    const field = picker.altInput ?? picker.input;
    field.disabled = disabled;
  }, [disabled]);

  const showClear = clearable && !disabled && Boolean(value ?? defaultDate);

  /**
   * `clear()` triggers flatpickr's own change hook, which is what feeds
   * `onValueChange` — so the empty string reaches the parent through exactly
   * the path a picked date does, rather than through a second code path that
   * could disagree with it.
   */
  const handleClear = () => {
    const picker = pickerRef.current;
    if (picker) {
      picker.clear();
      return;
    }
    onValueChangeRef.current?.("");
  };

  const adornment = ADORNMENT[size];

  return (
    <div>
      {label && (
        <Label htmlFor={id} required={required}>
          {label}
        </Label>
      )}

      <div className="relative">
        <input
          ref={inputRef}
          id={id}
          name={name}
          placeholder={placeholder}
          disabled={disabled}
          aria-label={ariaLabel}
          className={`${className ?? defaultInputClass}${
            showClear ? adornment.inset : ""
          }`}
        />

        {showClear && (
          <button
            type="button"
            onClick={handleClear}
            aria-label={ariaLabel ? `Clear ${ariaLabel}` : "Clear date"}
            className={`focus-visible:ring-brand-500/40 absolute top-1/2 hover:text-gray-800 ${adornment.clearOffset} flex size-6 -translate-y-1/2 items-center justify-center rounded text-gray-600 focus-visible:ring-2 focus-visible:outline-none dark:text-gray-400 dark:hover:text-gray-300`}
          >
            <CloseIcon className="size-3.5" />
          </button>
        )}

        <span
          className={`pointer-events-none absolute top-1/2 ${adornment.iconOffset} -translate-y-1/2 text-gray-500 dark:text-gray-400`}
        >
          <CalenderIcon className={adornment.icon} />
        </span>
      </div>
      {hint && (
        <p className="mt-1.5 text-xs text-gray-500 dark:text-gray-400">
          {hint}
        </p>
      )}
    </div>
  );
}
