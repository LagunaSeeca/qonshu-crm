"use client";
import { useRouter } from "next/navigation";
import { DateRangeError, DateRangeInputs, useDateRangeDraft } from "@/components/PeriodControl";
import { rangeHref, type CustomDates, type Range, type Who } from "./range";

/** PeriodControl's From/To pair for My Work. The URL is the state; this only holds half-typed dates. */
export function CustomRange({ range: active, who, custom }: { range: Range; who: Who; custom?: CustomDates }) {
  const router = useRouter();
  const dates = useDateRangeDraft(
    { from: custom?.from ?? "", to: custom?.to ?? "" },
    [active, custom?.from, custom?.to].join("|"),
    (range) => router.push(rangeHref("custom", who, range)),
  );
  return (
    <div className="flex flex-col gap-1.5">
      <DateRangeInputs idPrefix="work" from={dates.from} to={dates.to} error={dates.error} onDate={dates.onDate} />
      <DateRangeError idPrefix="work" error={dates.error} />
    </div>
  );
}
