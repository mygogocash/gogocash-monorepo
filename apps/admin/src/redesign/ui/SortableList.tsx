"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { IconButton } from "./Button";

/** One row: a stable ID and the words that name it ("Shopee TH"). */
export type SortableItem = { id: string; label: string };

export type SortableListProps<T extends SortableItem> = {
  /** The list's accessible name: "Top brands in Thailand, in order". */
  label: string;
  /** The rows in their current order. */
  items: readonly T[];
  /** Called with every row in the new order after a drag or a keyboard move. */
  onReorder: (items: T[]) => void;
  /** What a row shows after its handle and number. Default: the label. */
  renderItem?: (item: T) => ReactNode;
  /** A viewer: the numbers stay; no handle, no drag, no keyboard move. */
  disabled?: boolean;
};

function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/**
 * The SortableList card: numbered rows, each with a drag handle. Drag a row
 * onto another to put it there, or focus a handle and use the up and down
 * arrows (Home and End for the top and the bottom). Every move is announced
 * with the row's new position, and focus stays on the moved row's handle.
 */
export default function SortableList<T extends SortableItem>({
  label,
  items,
  onReorder,
  renderItem,
  disabled = false,
}: SortableListProps<T>) {
  const hintId = useId();
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const handleRefs = useRef(new Map<string, HTMLButtonElement>());
  const focusAfterMove = useRef<string | null>(null);

  // A keyboard move re-renders the row in its new place; keep focus on it.
  useEffect(() => {
    const id = focusAfterMove.current;
    if (!id) return;
    focusAfterMove.current = null;
    handleRefs.current.get(id)?.focus();
  }, [items]);

  function move(from: number, to: number) {
    if (from === to || to < 0 || to >= items.length) return;
    setAnnouncement(
      `${items[from].label} moved to position ${to + 1} of ${items.length}.`,
    );
    onReorder(moveItem(items, from, to));
  }

  function onHandleKeyDown(
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) {
    const last = items.length - 1;
    let to: number | null = null;
    if (event.key === "ArrowUp") to = index - 1;
    else if (event.key === "ArrowDown") to = index + 1;
    else if (event.key === "Home") to = 0;
    else if (event.key === "End") to = last;
    if (to === null) return;
    event.preventDefault();
    if (to < 0 || to > last || to === index) return;
    focusAfterMove.current = items[index].id;
    move(index, to);
  }

  return (
    <div className="font-ggc flex flex-col gap-2">
      <ol aria-label={label} className="m-0 flex list-none flex-col gap-2 p-0">
        {items.map((item, index) => (
          <li
            key={item.id}
            draggable={!disabled}
            onDragStart={
              disabled
                ? undefined
                : (event) => {
                    setDragIndex(index);
                    event.dataTransfer?.setData("text/plain", item.id);
                    if (event.dataTransfer) {
                      event.dataTransfer.effectAllowed = "move";
                    }
                  }
            }
            onDragOver={
              disabled ? undefined : (event) => event.preventDefault()
            }
            onDrop={
              disabled
                ? undefined
                : (event) => {
                    event.preventDefault();
                    if (dragIndex !== null) move(dragIndex, index);
                    setDragIndex(null);
                  }
            }
            onDragEnd={disabled ? undefined : () => setDragIndex(null)}
            className={`rounded-ggc-lg border-ggc-line bg-ggc-surface flex min-h-11 items-center gap-3 border py-1.5 pr-3 pl-1.5 ${
              dragIndex === index ? "opacity-50" : ""
            }`}
          >
            {disabled ? null : (
              <IconButton
                ref={(node) => {
                  if (node) handleRefs.current.set(item.id, node);
                  else handleRefs.current.delete(item.id);
                }}
                label={`Move ${item.label}, position ${index + 1} of ${items.length}`}
                icon="menu"
                size={32}
                aria-describedby={hintId}
                onKeyDown={(event) => onHandleKeyDown(event, index)}
                className="cursor-grab"
              />
            )}
            <span className="text-ggc-body text-ggc-ink-muted w-6 shrink-0 text-right tabular-nums">
              {index + 1}
            </span>
            <div className="min-w-0 flex-auto">
              {renderItem ? (
                renderItem(item)
              ) : (
                <span className="text-ggc-body text-ggc-ink">{item.label}</span>
              )}
            </div>
          </li>
        ))}
      </ol>
      {disabled ? null : (
        <p id={hintId} className="sr-only">
          Press the up or down arrow to move a row. Home and End move it to the
          top or the bottom.
        </p>
      )}
      <p role="status" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}
