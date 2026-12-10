import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/guards";
import { quarterOf } from "@/lib/fiscal-quarter";
import { getT } from "@/lib/i18n/server";
import { PageHeader } from "@/components/PageHeader";
import { OkrAdmin } from "./OkrAdmin";

type Sp = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function OkrsPage({ searchParams }: { searchParams: Promise<Sp> }) {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  // Same shape as /settlements: a caller without the capability is bounced, not shown an error.
  if (!can(user, "view_okrs")) redirect("/dashboard");

  const t = await getT();
  const sp = await searchParams;
  const now = quarterOf(new Date());
  const fy = Number(first(sp.fy));
  const q = Number(first(sp.q));
  const valid = Number.isInteger(fy) && fy >= 2000 && fy <= 2100 && [1, 2, 3, 4].includes(q);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("OKRs")}
        subtitle={t("Quarterly objectives and key results on the Sep–Aug fiscal calendar.")}
      />
      {/* The board is fetched from /api/okrs by the client so the quarter picker can move without a
          full navigation; the server still decides what rows arrive (money rows may be absent). */}
      <OkrAdmin initialFy={valid ? fy : now.fy} initialQ={valid ? q : now.q} />
    </div>
  );
}
