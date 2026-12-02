import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { prisma } from "@/db/client";
import { listProspects } from "@/lib/tenant/prospects";
import { toClientRow } from "./adapt";
import { ProspectsView } from "./ProspectsView";

// THE BUILDING PLANNING REGISTER. Rows come straight from the service (never over HTTP), grouped
// by area, promoted rows included: the "Show promoted" switch and the area chip counts are
// resolved on the client so toggling them never refetches. Scope is enforced inside the service,
// which also refuses PARTNER_VIEWER and ONBOARDING (the layout bounces them first).
export default async function ProspectsPage({
  searchParams,
}: {
  searchParams: Promise<{ area?: string; promoted?: string }>;
}) {
  const user = await getSessionUser();
  if (!user) redirect("/login");

  const sp = await searchParams;
  const groups = await listProspects(prisma, user, { includePromoted: true });
  const service = groups.flatMap((g) => g.prospects);

  // The panel's history. One query for every row — the ids come from the scoped read above, so
  // this cannot reach a row the caller may not see. Same order as the service (ATTEMPT_ORDER).
  const attempts = service.length
    ? await prisma.prospectAttempt.findMany({
        where: { prospectId: { in: service.map((r) => r.id) } },
        orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }],
        select: { id: true, prospectId: true, channel: true, outcome: true, note: true, occurredAt: true },
      })
    : [];
  const byProspect = new Map<string, typeof attempts>();
  for (const a of attempts) {
    const list = byProspect.get(a.prospectId) ?? [];
    list.push(a);
    byProspect.set(a.prospectId, list);
  }

  // ONE "now" FOR THE WHOLE RENDER, passed down — see work/page.tsx. A `new Date()` inside a
  // component that server-renders and hydrates gives two answers and the relative text flashes.
  const nowIso = new Date().toISOString();

  return (
    <ProspectsView
      rows={service.map((r) => toClientRow(r, byProspect.get(r.id) ?? []))}
      initialArea={typeof sp.area === "string" ? sp.area.trim() : ""}
      initialShowPromoted={sp.promoted === "1"}
      nowIso={nowIso}
    />
  );
}
