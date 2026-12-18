"use client";

// THE AREA PICKER — A FREE-TEXT COMBOBOX, NOT A SELECT.
//
// Areas are not a fixed list: "Bayil", "Yasamal", "8-ci mikrorayon" are whatever the person
// walking the district calls them, and the FIRST row of a new area has to be addable without a
// settings page. A base-ui Select cannot take free text at all, so a Select here would mean either
// a seeded area table (which nobody will maintain) or a second "add area" dialog in front of the
// quick-add loop this page exists to make fast.
//
// So: type to filter the areas you already have; if what you typed is not one of them, the last
// row of the list offers to make it one. The choice lands in `?area=` so a reload, a bookmark and
// a link all keep it.

import * as React from "react";
import { MapPin, Plus } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { filterAreas, isExistingArea, localAreaKey, type AreaOption } from "./types";

export type AreaSelection = { key: string; label: string };

export function AreaPicker({
  options,
  value,
  onSelect,
}: {
  options: AreaOption[];
  value: AreaSelection | null;
  onSelect(selection: AreaSelection): void;
}) {
  const t = useT();
  const [query, setQuery] = React.useState("");
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(0);
  const boxRef = React.useRef<HTMLDivElement>(null);

  // While closed the input shows the current selection; typing takes over. Keeping these as one
  // field (rather than a separate "display value") is what makes the text editable in place.
  const text = open ? query : (value?.label ?? "");
  const matches = React.useMemo(() => filterAreas(options, open ? query : ""), [options, query, open]);
  const offerNew = open && query.trim().length > 0 && !isExistingArea(options, query);
  const rowCount = matches.length + (offerNew ? 1 : 0);

  // Close on an outside click. Esc is handled on the input itself (keydown below).
  React.useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  function commit(index: number) {
    if (offerNew && index === matches.length) {
      const label = query.trim();
      onSelect({ key: localAreaKey(label), label });
    } else {
      const option = matches[index];
      if (!option) return;
      onSelect({ key: option.key, label: option.label });
    }
    setOpen(false);
    setQuery("");
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        setActive(0);
        return;
      }
      if (rowCount === 0) return;
      setActive((i) => (e.key === "ArrowDown" ? (i + 1) % rowCount : (i - 1 + rowCount) % rowCount));
      return;
    }
    if (e.key === "Enter") {
      // Swallowed even when nothing is highlighted: this input sits on a page full of forms, and a
      // stray Enter must not submit the quick-add row behind the list.
      e.preventDefault();
      if (open) commit(active);
      return;
    }
    if (e.key === "Escape") {
      setOpen(false);
      setQuery("");
    }
  }

  return (
    <div ref={boxRef} className="relative w-full sm:w-72">
      <Label htmlFor="prospect-area" className="mb-1.5 block text-xs text-muted-foreground">
        {t("Area")}
      </Label>
      <div className="relative">
        <MapPin
          size={14}
          className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          id="prospect-area"
          role="combobox"
          aria-expanded={open}
          aria-controls="prospect-area-list"
          aria-autocomplete="list"
          aria-activedescendant={open && rowCount > 0 ? `prospect-area-opt-${active}` : undefined}
          autoComplete="off"
          placeholder={t("Type an area, e.g. Bayil")}
          className="pl-8"
          value={text}
          // Opens on a click or on typing, never on focus alone: a dialog gives its first field focus
          // on arrival, and a list that opens by itself covers the fields below it.
          onClick={() => {
            if (open) return;
            setOpen(true);
            setQuery("");
            setActive(0);
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
      </div>

      {open && (
        <ul
          id="prospect-area-list"
          role="listbox"
          aria-label={t("Areas")}
          className="absolute z-30 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-md"
        >
          {matches.map((option, i) => (
            <li key={option.key} role="none">
              <button
                type="button"
                id={`prospect-area-opt-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseEnter={() => setActive(i)}
                onClick={() => commit(i)}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm",
                  i === active ? "bg-muted text-foreground" : "text-muted-foreground",
                )}
              >
                <span className="truncate">{option.label}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{option.count}</span>
              </button>
            </li>
          ))}

          {offerNew && (
            <li role="none">
              <button
                type="button"
                id={`prospect-area-opt-${matches.length}`}
                role="option"
                aria-selected={active === matches.length}
                onMouseEnter={() => setActive(matches.length)}
                onClick={() => commit(matches.length)}
                className={cn(
                  "flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm",
                  active === matches.length ? "bg-muted text-foreground" : "text-muted-foreground",
                )}
              >
                <Plus size={13} className="shrink-0" aria-hidden="true" />
                <span className="truncate">{t('Use "{area}" as a new area', { area: query.trim() })}</span>
              </button>
            </li>
          )}

          {rowCount === 0 && (
            <li role="none" className="px-2 py-1.5 text-sm text-muted-foreground">
              {t("No areas yet — type one to start.")}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

/**
 * The area chips. On a phone these ARE the navigation — the combobox is for adding an area and for
 * a long list, while moving between the three or four areas somebody actually works is one tap.
 * They scroll horizontally rather than wrapping, so the table below never gets pushed off-screen.
 */
export function AreaChips({
  options,
  activeKey,
  onSelect,
}: {
  options: AreaOption[];
  activeKey: string | null;
  onSelect(selection: AreaSelection): void;
}) {
  const t = useT();
  if (options.length === 0) return null;
  return (
    <div
      role="tablist"
      aria-label={t("Areas")}
      className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {options.map((o) => {
        const selected = o.key === activeKey;
        return (
          <button
            key={o.key}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onSelect({ key: o.key, label: o.label })}
            className={cn(
              "shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition-colors duration-150",
              "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              selected
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-background text-muted-foreground hover:bg-muted/50 hover:text-foreground",
            )}
          >
            {o.label}
            <span className={cn("ml-1.5", selected ? "opacity-80" : "text-muted-foreground")}>{o.count}</span>
          </button>
        );
      })}
    </div>
  );
}
