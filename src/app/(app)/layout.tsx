import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { getSessionUser } from "@/lib/auth/session";
import { getCurrentUser } from "@/lib/tenant/me";
import { prisma } from "@/db/client";
import { AppShell } from "@/components/AppShell";
import { redirectForRole } from "./_lib/route-gates";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) redirect("/login");
  // The owner (SUPER_ADMIN) now lives in this same app — there is no separate platform area. A
  // login with no company has nothing to show here.
  if (!sessionUser.companyId) redirect("/login");

  // PARTNER_VIEWER and ONBOARDING each reach only a few prefixes of the tenant app; every other
  // route is redirected to their own landing page rather than left to 500 in a server component.
  // The rule itself (and why the pathname may be empty) lives in ./_lib/route-gates.
  const pathname = (await headers()).get("x-pathname") ?? "";
  const bounceTo = redirectForRole(sessionUser.role, pathname);
  if (bounceTo) redirect(bounceTo);

  const currentUser = await getCurrentUser(prisma, sessionUser);

  return (
    <AppShell
      role={currentUser.role}
      companyName={currentUser.companyName}
      teamName={currentUser.teamName}
      userName={currentUser.name}
      userEmail={currentUser.email}
    >
      {children}
    </AppShell>
  );
}
