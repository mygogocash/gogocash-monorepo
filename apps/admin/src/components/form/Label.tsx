import React, { FC, ReactNode } from "react";
import { twMerge } from "tailwind-merge";

interface LabelProps {
  htmlFor?: string;
  children: ReactNode;
  className?: string;
  /**
   * Marks the field as required: renders a visible `*` (aria-hidden, so screen
   * readers don't announce the glyph) plus an sr-only "(required)" hint so the
   * requirement is conveyed to everyone.
   */
  required?: boolean;
  /**
   * Marks the field as explicitly optional.
   *
   * The mirror of `required`, for fields where an operator would otherwise
   * have to infer it from a blank space. Written out in grey rather than
   * signalled by a glyph: it is a reassurance, not a demand, and a second
   * coloured symbol would read as a second kind of warning.
   *
   * Ignored when `required` is also set — contradictory props are a caller
   * mistake, and showing both would tell the operator two opposite things.
   */
  optional?: boolean;
}

const Label: FC<LabelProps> = ({
  htmlFor,
  children,
  className,
  required,
  optional,
}) => {
  return (
    <label
      htmlFor={htmlFor}
      className={twMerge(
        // Default classes that apply by default
        "mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-400",

        // User-defined className that can override the default margin
        className,
      )}
    >
      {children}
      {required && (
        <>
          {" "}
          <span aria-hidden="true" className="text-error-500">
            *
          </span>
          <span className="sr-only">(required)</span>
        </>
      )}
      {!required && optional && (
        <>
          {" "}
          <span className="text-xs font-normal text-gray-500 dark:text-gray-400">
            (optional)
          </span>
        </>
      )}
    </label>
  );
};

export default Label;
