"use client";

import { useId } from "react";
import { ControlButton, ControlSelect } from "@/components/ui/control/Control";
import {
  FLOATING_WIDGET_SIZES,
  FLOATING_WIDGET_SHAPES,
  FLOATING_WIDGET_CORNERS,
  resolveFloatingWidgetAppearance,
  type FloatingWidgetAppearance,
} from "@gogocash/contracts";

const SHAPE_LABELS = {
  circle: "Circle",
  "rounded-square": "Rounded square",
  artwork: "Original artwork",
};
const CORNER_LABELS = {
  "top-left": "Top left",
  "top-right": "Top right",
  "bottom-left": "Bottom left",
  "bottom-right": "Bottom right",
};
const LABEL = "text-head-sm mb-1 block text-gray-800 dark:text-gray-300";

export default function FloatingWidgetAppearanceEditor({
  value,
  disabled,
  onChange,
}: {
  value: FloatingWidgetAppearance | null | undefined;
  disabled: boolean;
  onChange: (value: FloatingWidgetAppearance | null) => void;
}) {
  const id = useId();
  const appearance = resolveFloatingWidgetAppearance(value);
  return (
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className={LABEL}>Appearance</legend>
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label htmlFor={`${id}-size`} className={LABEL}>
            Size
          </label>
          <ControlSelect
            id={`${id}-size`}
            value={appearance.size}
            disabled={disabled}
            onChange={(event) => {
              const size = FLOATING_WIDGET_SIZES.find(
                (size) => String(size) === event.target.value,
              );
              if (size !== undefined) onChange({ ...appearance, size });
            }}
          >
            {FLOATING_WIDGET_SIZES.map((size) => (
              <option key={size} value={size}>
                {size} dp
              </option>
            ))}
          </ControlSelect>
        </div>
        <div>
          <label htmlFor={`${id}-shape`} className={LABEL}>
            Shape
          </label>
          <ControlSelect
            id={`${id}-shape`}
            value={appearance.shape}
            disabled={disabled}
            onChange={(event) => {
              const shape = FLOATING_WIDGET_SHAPES.find(
                (shape) => shape === event.target.value,
              );
              if (shape) onChange({ ...appearance, shape });
            }}
          >
            {FLOATING_WIDGET_SHAPES.map((shape) => (
              <option key={shape} value={shape}>
                {SHAPE_LABELS[shape]}
              </option>
            ))}
          </ControlSelect>
        </div>
        <div>
          <label htmlFor={`${id}-corner`} className={LABEL}>
            Starting corner
          </label>
          <ControlSelect
            id={`${id}-corner`}
            value={appearance.corner}
            disabled={disabled}
            onChange={(event) => {
              const corner = FLOATING_WIDGET_CORNERS.find(
                (corner) => corner === event.target.value,
              );
              if (corner) onChange({ ...appearance, corner });
            }}
          >
            {FLOATING_WIDGET_CORNERS.map((corner) => (
              <option key={corner} value={corner}>
                {CORNER_LABELS[corner]}
              </option>
            ))}
          </ControlSelect>
        </div>
      </div>
      <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
        The starting corner applies before a member drags the widget. Their
        saved position takes priority.
      </p>
      <ControlButton
        role="secondary"
        size="S"
        disabled={disabled}
        onClick={() => onChange(null)}
      >
        Reset appearance
      </ControlButton>
    </fieldset>
  );
}
