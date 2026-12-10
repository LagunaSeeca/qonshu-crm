"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PeriodControl, useDateRangeDraft } from "@/components/PeriodControl";
import { bakuToday } from "@/lib/baku-time";
import { useT } from "@/lib/i18n/client";
import { isPeriodPreset, resolvePeriodPreset, type PeriodPreset } from "@/lib/period-presets";
import { inclusiveEndDate, resolvePeriod, type PeriodKey } from "@/lib/reports/period";

/** `label` is shown as given: the page translates it, since some labels are building names. */
export type FilterOption = { value: string; label: string };

const ALL_BUILDINGS = "__all__";

type UrlPeriod = { period: string | null; from: string | null; to: string | null };

// CALENDAR DATES ONLY. These pages resolve their period with resolvePeriodPreset, whose `to` is
// INCLUSIVE, while resolvePeriod's is the first instant AFTER the period. The two never meet here:
// a period is named by its first and last Baku DAY, and the page's own resolver turns those days
// into instants. Never pass an instant from resolvePeriod through to a settlements query.
function daysOf(type: "TODAY" | "WEEK"): { from: string; to: string } {
  const p = resolvePeriod({ type });
  return { from: bakuToday(p.from), to: inclusiveEndDate(p.to) };
}

/** Which button the URL's period lights up, plus the dates to show when it is none of them. */
function readPeriod({ period, from, to }: UrlPeriod, defaultPreset: PeriodPreset): { key: PeriodKey; from: string; to: string } {
  // The page's resolver lets explicit dates win over any preset, so they win here too.
  if (from || to || period === "custom") {
    for (const key of ["TODAY", "WEEK"] as const) {
      const days = daysOf(key);
      if (days.from === from && days.to === to) return { key, from: "", to: "" };
    }
    return { key: "CUSTOM", from: from ?? "", to: to ?? "" };
  }
  const preset = isPeriodPreset(period) ? period : defaultPreset;
  if (preset === "this-month") return { key: "MONTH", from: "", to: "" };
  if (preset === "this-year") return { key: "YEAR", from: "", to: "" };
  // "last-month" has no button, but old links still carry it: show it as the dates it means.
  const p = resolvePeriodPreset({ preset });
  return { key: "CUSTOM", from: bakuToday(p.from), to: bakuToday(p.to) };
}

// URL-driven filter bar. State lives in search params (?period, ?from, ?to, ?q, ?building, ?status)
// so views are shareable and server-renderable; the page reads the same params in its server
// component. Every control is optional: pass only the props a page needs. A control's param is
// removed from the URL when it is at its default (period = `defaultPreset`, status = the FIRST
// option, building = "all").
export function FilterBar({
  showPeriod,
  defaultPreset = "this-month",
  showSearch,
  searchPlaceholder,
  buildingOptions,
  statusOptions,
  statusLabel,
  className,
}: {
  showPeriod?: boolean;
  defaultPreset?: PeriodPreset;
  showSearch?: boolean;
  searchPlaceholder?: string;
  buildingOptions?: FilterOption[];
  statusOptions?: FilterOption[];
  statusLabel?: string;
  className?: string;
}) {
  const t = useT();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [q, setQ] = useState(params.get("q") ?? "");
  const [pending, startTransition] = useTransition();

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  function update(changes: Record<string, string | null>) {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v); else next.delete(k);
    }
    const qs = next.toString();
    startTransition(() => router.replace(qs ? `${pathname}?${qs}` : pathname));
  }

  const urlPeriod: UrlPeriod = { period: params.get("period"), from: params.get("from"), to: params.get("to") };
  const applied = readPeriod(urlPeriod, defaultPreset);
  const dates = useDateRangeDraft(
    applied,
    [urlPeriod.period, urlPeriod.from, urlPeriod.to].join("|"),
    (range) => update({ period: "custom", ...range }),
  );

  function selectPeriod(key: Exclude<PeriodKey, "CUSTOM">) {
    dates.reset();
    if (key === "TODAY" || key === "WEEK") {
      update({ period: "custom", ...daysOf(key) });
      return;
    }
    const preset: PeriodPreset = key === "MONTH" ? "this-month" : "this-year";
    // Dropping the explicit dates matters: they would otherwise override the preset.
    update({ period: preset === defaultPreset ? null : preset, from: null, to: null });
  }

  const buildingItems: Record<string, string> = {
    [ALL_BUILDINGS]: t("All buildings"),
    ...Object.fromEntries((buildingOptions ?? []).map((o) => [o.value, o.label])),
  };
  const statusItems: Record<string, string> = Object.fromEntries((statusOptions ?? []).map((o) => [o.value, o.label]));
  const statusDefault = statusOptions?.[0]?.value;

  return (
    <div className={className ?? "flex flex-wrap items-center gap-2"}>
      {showPeriod && (
        <PeriodControl
          idPrefix="filter"
          period={dates.editing ? "CUSTOM" : applied.key}
          from={dates.from}
          to={dates.to}
          loading={pending}
          error={dates.error}
          onPreset={selectPeriod}
          onDate={dates.onDate}
        />
      )}
      {showSearch && (
        <Input
          type="search"
          aria-label={t("Search by building name")}
          placeholder={searchPlaceholder ?? t("Search buildings...")}
          value={q}
          onChange={(e) => {
            const v = e.target.value;
            setQ(v);
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => update({ q: v.trim() || null }), 300);
          }}
          className="h-8 w-56 text-sm"
        />
      )}
      {buildingOptions && (
        <Select
          items={buildingItems}
          value={params.get("building") ?? ALL_BUILDINGS}
          onValueChange={(v) => { if (v) update({ building: v === ALL_BUILDINGS ? null : v }); }}
        >
          <SelectTrigger size="sm" className="w-44" aria-label={t("Building")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_BUILDINGS}>{t("All buildings")}</SelectItem>
            {buildingOptions.map((o) => (
              <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {statusOptions && statusOptions.length > 0 && (
        <Select
          items={statusItems}
          value={params.get("status") ?? statusDefault ?? ""}
          onValueChange={(v) => { if (v) update({ status: v === statusDefault ? null : v }); }}
        >
          <SelectTrigger size="sm" className="w-36" aria-label={statusLabel ?? t("Status")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {statusOptions.map((o) => (
              <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </div>
  );
}
