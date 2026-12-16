"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Role } from "@prisma/client";
import {
  LayoutDashboard,
  Users,
  Building2,
  BarChart3,
  Briefcase,
  UsersRound,
  Link2,
  Landmark,
  FileBarChart,
  ListTodo,
  ReceiptText,
  ClipboardCheck,
  Target,
} from "lucide-react";
import { isAdmin, can } from "@/lib/auth/guards";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/core";

const NAV: { href: string; label: MessageKey; icon: typeof Users }[] = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/work", label: "My Work", icon: ListTodo },
  { href: "/crm", label: "Sales CRM", icon: Briefcase },
  { href: "/accounts", label: "Partner Buildings", icon: Building2 },
  { href: "/onboarding", label: "Onboarding", icon: ClipboardCheck },
  { href: "/settlements", label: "Settlements", icon: Landmark },
  { href: "/service-fees", label: "Service fees", icon: ReceiptText },
  { href: "/reports", label: "Reports", icon: FileBarChart },
  { href: "/analytics", label: "Analytics", icon: BarChart3 },
  { href: "/okrs", label: "OKRs", icon: Target },
];

// Partner logins are read-only and scoped to a single account: they only ever see
// Analytics, Settlements, and Service fees — everything else (CRM, accounts, reports, team
// admin) is hidden from the nav entirely, not just gated on click.
const PARTNER_NAV_HREFS = new Set(["/analytics", "/settlements", "/service-fees"]);

// Activation staff get the same two pages (app)/layout.tsx lets them reach: the onboarding queue
// and the buildings they are assigned to. The rest of the nav is not merely a dead link for them —
// /dashboard, /work, /crm and /reports all resolve their scope through leadScopeWhere, which THROWS
// for this role, so an offered link would be a 500 rather than a 403. Keep this set and
// ONBOARDING_ALLOWED_PREFIXES in (app)/_lib/route-gates.ts in step: a link here that the layout
// bounces is a nav item that silently teleports people to /onboarding.
const ONBOARDING_NAV_HREFS = new Set(["/onboarding", "/accounts"]);

// Support staff: live buildings, their checklists and usage figures. In step with
// SUPPORT_ALLOWED_PREFIXES in (app)/_lib/route-gates.ts, for the reason above.
const SUPPORT_NAV_HREFS = new Set(["/accounts", "/onboarding", "/analytics"]);

interface SidebarProps {
  role: Role;
  companyName?: string | null;
  /** The viewer's team. Shown in the footer: with one company, the team is what tells people which book they are in. */
  teamName?: string | null;
  /** Called when a nav link is activated — used to close the mobile drawer on navigation. */
  onNavigate?: () => void;
}

export function Sidebar({ role, companyName, teamName, onNavigate }: SidebarProps) {
  const t = useT();
  const pathname = usePathname();
  // Built from the real role helper so the nav can never disagree with the server guards.
  const navUser = { id: "", companyId: null, teamId: null, role };
  const nav =
    role === "PARTNER_VIEWER"
      ? NAV.filter((item) => PARTNER_NAV_HREFS.has(item.href))
      : role === "ONBOARDING"
        ? NAV.filter((item) => ONBOARDING_NAV_HREFS.has(item.href))
        : role === "SUPPORT"
          ? NAV.filter((item) => SUPPORT_NAV_HREFS.has(item.href))
          : NAV;
  // /settlements refuses callers without view_settlements (a MEMBER), so don't offer a dead link.
  const canSettle = can(navUser, "view_settlements");
  // Same rule for the onboarding queue: the page itself redirects callers without the capability,
  // so the entry appears exactly for ONBOARDING, MEMBER, COMPANY_ADMIN and SUPER_ADMIN. Gated on
  // the capability rather than on a role list so widening manage_onboarding cannot leave the nav
  // behind — and a PARTNER_VIEWER, who must never see the internal checklist, is refused here as
  // well as by PARTNER_NAV_HREFS above.
  const canOnboard = can(navUser, "manage_onboarding");
  // /okrs redirects callers without view_okrs, so the entry follows the capability (a PARTNER_VIEWER
  // and ONBOARDING never reach it anyway: PARTNER_NAV_HREFS / ONBOARDING_NAV_HREFS omit it).
  const canOkrs = can(navUser, "view_okrs");
  const visibleNav = nav.filter(
    (item) =>
      (item.href !== "/settlements" || canSettle) &&
      (item.href !== "/onboarding" || canOnboard) &&
      (item.href !== "/okrs" || canOkrs),
  );

  // Team admins and the owner administer users AND decide partner links — a team admin confirms
  // the pending links their own team staked (src/lib/tenant/partner-link-approval.ts), which is
  // why Partner links is no longer owner-only here. Only the owner manages teams, and only the
  // owner sees the direct-assign card on that page (the page itself decides that, not the nav).
  const adminNav: { href: string; label: MessageKey; icon: typeof Users }[] = [
    ...(isAdmin(navUser)
      ? [
          { href: "/users", label: "Users" as const, icon: Users },
          { href: "/partner-links", label: "Partner links" as const, icon: Link2 },
        ]
      : []),
    ...(role === "SUPER_ADMIN" ? [{ href: "/teams", label: "Teams" as const, icon: UsersRound }] : []),
  ];

  function isActive(href: string) {
    if (!pathname) return false;
    if (href === "/dashboard") return pathname === "/dashboard";
    return pathname.startsWith(href);
  }

  const footerLabel = teamName ?? companyName;

  return (
    <nav
      className="flex flex-col w-60 h-full border-r border-border bg-card shrink-0"
      aria-label={t("Main navigation")}
    >
      {/* Brand wordmark */}
      <div className="h-14 flex items-center px-5 border-b border-border">
        <span className="text-[17px] font-700 tracking-tight text-foreground select-none">
          Qonshu
        </span>
      </div>

      {/* Nav items */}
      <div className="flex flex-col gap-0.5 p-3 flex-1 overflow-y-auto">
        {visibleNav.map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            onClick={onNavigate}
            className={cn(
              "flex items-center gap-3 px-3 py-2 rounded-md text-sm font-medium transition-colors duration-150 cursor-pointer",
              isActive(href)
                ? "bg-accent/10 text-accent border-l-2 border-accent pl-[10px]"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            )}
          >
            <Icon
              size={16}
              className={cn(
                "shrink-0",
                isActive(href) ? "text-accent" : "text-muted-foreground"
              )}
              aria-hidden="true"
            />
            {t(label)}
          </Link>
        ))}

        {adminNav.map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            onClick={onNavigate}
            className={cn(
              "flex items-center gap-3 px-3 py-2 rounded-md text-sm font-medium transition-colors duration-150 cursor-pointer",
              isActive(href)
                ? "bg-accent/10 text-accent border-l-2 border-accent pl-[10px]"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            )}
          >
            <Icon
              size={16}
              className={cn("shrink-0", isActive(href) ? "text-accent" : "text-muted-foreground")}
              aria-hidden="true"
            />
            {t(label)}
          </Link>
        ))}
      </div>

      {/* Footer — company name + role chip */}
      {(companyName || role) && (
        <div className="p-3 border-t border-border">
          <div className="flex items-center gap-2 px-3 py-2">
            {footerLabel && (
              <span className="text-xs font-medium text-muted-foreground truncate flex-1">
                {footerLabel}
              </span>
            )}
            <Badge
              variant="outline"
              className="text-[10px] px-1.5 py-0 font-medium shrink-0"
            >
              {role === "SUPER_ADMIN"
                ? t("Super Admin")
                : role === "COMPANY_ADMIN"
                  ? t("Team Admin")
                  : role === "PARTNER_VIEWER"
                    ? t("Partner")
                    : role === "ONBOARDING"
                      ? t("Onboarding")
                      : role === "SUPPORT"
                        ? t("Support")
                        : t("Member")}
            </Badge>
          </div>
        </div>
      )}
    </nav>
  );
}
