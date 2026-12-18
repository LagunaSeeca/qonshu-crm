"use client";
import { useRouter } from "next/navigation";
import { DateRangeError, DateRangeInputs, useDateRangeDraft } from "@/components/PeriodControl";
import { workHref, type WorkFilters, type WorkView } from "./board";

/** PeriodControl's From/To pair for My Work. The URL is the state; this only holds half-typed dates. */
export function CustomRange({ view, filters }: { view: WorkView; filters: WorkFilters }) {
  const router = useRouter();
  const { range, custom } = filters;
  const dates = useDateRangeDraft(
    { from: custom?.from ?? "", to: custom?.to ?? "" },
    [range, custom?.from, custom?.to].join("|"),
    (next) => router.push(workHref(view, { ...filters, range: "custom", custom: next })),
  );
  return (
    <div className="flex flex-col gap-1.5">
      <DateRangeInputs idPrefix="work" from={dates.from} to={dates.to} error={dates.error} onDate={dates.onDate} />
      <DateRangeError idPrefix="work" error={dates.error} />
    </div>
  );
}
