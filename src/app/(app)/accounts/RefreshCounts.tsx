"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n/client";

// The owner's on-demand run of the daily apartment count (POST /api/accounts/unit-counts).
export function RefreshCounts() {
  const t = useT();
  const router = useRouter();
  const [loading, setLoading] = useState(false);

  async function refresh() {
    setLoading(true);
    try {
      const res = await fetch("/api/accounts/unit-counts", { method: "POST" });
      if (!res.ok) {
        toast.error(t("The apartment counts could not be refreshed. Please try again."));
        return;
      }
      const { total, updated } = (await res.json()) as { total: number; updated: number };
      if (total === 0) toast.info(t("No building has an approved partner link yet."));
      else if (updated === total) toast.success(t("All apartment counts are up to date."));
      else {
        toast.warning(
          t("Apartment counts updated for {updated} of {total} buildings. The others keep their last count.", { updated, total }),
        );
      }
      router.refresh();
    } catch {
      toast.error(t("The apartment counts could not be refreshed. Please try again."));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Button type="button" size="sm" variant="outline" onClick={refresh} disabled={loading}>
      <RefreshCw className={loading ? "animate-spin" : undefined} />
      {loading ? t("Refreshing…") : t("Refresh counts")}
    </Button>
  );
}
