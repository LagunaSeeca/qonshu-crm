"use client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/PageHeader";
import { useT } from "@/lib/i18n/client";
import { fmtBaku } from "@/lib/baku-time";
import { stageName } from "@/lib/i18n/server-text";
import { LeadPeople } from "../LeadPeople";
import { MeetingSummary, type LeadMeeting } from "../MeetingGate";

export type LeadReadOnlyData = {
  title: string;
  contactName: string | null;
  companyName: string | null;
  email: string | null;
  phone: string | null;
  priority: string;
  source: string | null;
  expectedCloseDate: string | null;
  ownerName: string;
  assignees: { id: string; name: string }[];
  teamName: string;
  stageName: string;
  stageType: string;
  lostReason: string | null;
};

/** A colleague's lead: everything the list shows, nothing that writes. Display only; the server refuses writes anyway. */
export function LeadReadOnly({ lead, meeting }: { lead: LeadReadOnlyData; meeting?: LeadMeeting }) {
  const t = useT();
  const rows: [string, React.ReactNode][] = [
    [t("Contact Name"), lead.contactName],
    [t("Building"), lead.companyName],
    [t("Email"), lead.email],
    [t("Phone"), lead.phone],
    [t("Owner"), <LeadPeople key="p" ownerName={lead.ownerName} assignees={lead.assignees} />],
    [t("Team"), lead.teamName],
    [t("Priority"), t.dyn(lead.priority)],
    [t("Stage"), <Badge key="s" variant="outline">{stageName(t, lead.stageName)}</Badge>],
    [t("Source"), lead.source],
    [t("Expected close"), lead.expectedCloseDate ? fmtBaku(lead.expectedCloseDate, "date", t.locale) : null],
  ];
  if (lead.lostReason) rows.push([t("Lost reason"), lead.lostReason]);
  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <PageHeader title={lead.title} subtitle={t("View only — this lead belongs to a colleague.")} />
      <Card>
        <CardHeader className="border-b border-border pb-4">
          <CardTitle className="text-base font-semibold">{t("Lead Details")}</CardTitle>
        </CardHeader>
        <CardContent className="pt-4">
          <dl className="grid grid-cols-1 sm:grid-cols-[160px_1fr] gap-x-4 gap-y-3 text-sm">
            {rows.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="min-w-0">{value || "—"}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>
      {meeting && (
        <Card>
          <CardHeader className="border-b border-border pb-4">
            <CardTitle className="text-base font-semibold">{t("Meeting")}</CardTitle>
          </CardHeader>
          <CardContent className="pt-4">
            <MeetingSummary meeting={meeting} />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
