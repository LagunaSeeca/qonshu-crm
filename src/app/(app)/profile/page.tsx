import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { getT } from "@/lib/i18n/server";
import { PageHeader } from "@/components/PageHeader";
import { ProfileForm } from "./ProfileForm";

export default async function ProfilePage() {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const t = await getT();

  return (
    <div className="space-y-6">
      <PageHeader title={t("Profile")} subtitle={t("Manage your account settings")} />

      <ProfileForm />
    </div>
  );
}
