"use client";
import { useState } from "react";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2 } from "lucide-react";
import { useT } from "@/lib/i18n/client";
import { serverText } from "@/lib/i18n/server-text";

export function ProfileForm() {
  const t = useT();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);

  function reset() {
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      toast.error(t("New password and confirmation don't match"));
      return;
    }
    setLoading(true);
    try {
      const r = await fetch("/api/me/password", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      if (r.ok) {
        toast.success(t("Password changed"));
        reset();
      } else {
        const body = await r.json().catch(() => ({}));
        toast.error(
          r.status === 400 || r.status === 401
            ? t("Current password is incorrect")
            : serverText(t, body?.error, t("Failed to change password")),
        );
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <Card className="max-w-sm">
      <CardHeader>
        <CardTitle>{t("Change password")}</CardTitle>
        <CardDescription>{t("Update the password you use to sign in.")}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <div className="space-y-1.5">
            <Label htmlFor="current-password">{t("Current password")} <span aria-hidden="true">*</span></Label>
            <Input
              id="current-password"
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-password">{t("New password")} <span aria-hidden="true">*</span></Label>
            <Input
              id="new-password"
              type="password"
              placeholder={t("Min 8 characters")}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              minLength={8}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="confirm-password">{t("Confirm new password")} <span aria-hidden="true">*</span></Label>
            <Input
              id="confirm-password"
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              minLength={8}
              required
            />
          </div>
          <Button type="submit" className="w-full mt-1" disabled={loading}>
            {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t("Change password")}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
