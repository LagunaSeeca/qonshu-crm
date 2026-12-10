"use client";
import { useState } from "react";
import { signIn } from "next-auth/react";
import { toast } from "sonner";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { useT } from "@/lib/i18n/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2 } from "lucide-react";

export default function Login() {
  const t = useT();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    const r = await signIn("credentials", { email, password, redirect: false });
    if (r?.error) {
      toast.error(t("Invalid credentials"));
      setLoading(false);
    } else {
      // Hard navigation (not router.push): each role's landing is resolved by a server-side
      // layout redirect (partner -> /analytics; the owner now lands in this same app). A soft client
      // navigation that hits redirect() in the shared (app) layout lands the URL but renders
      // a blank tree — the bug behind "partner view is just blank". A full document load
      // follows the redirect correctly for every role.
      window.location.href = "/dashboard";
    }
  }

  return (
    <div className="relative min-h-screen flex items-center justify-center overflow-hidden bg-background p-4">
      {/* Subtle branded backdrop — radial glow in the accent hue, theme-aware via tokens. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10"
        style={{
          backgroundImage:
            "radial-gradient(ellipse 60% 50% at 50% 0%, color-mix(in oklch, var(--accent) 12%, transparent), transparent)",
        }}
      />

      <div className="absolute top-4 right-4">
        <LanguageSwitcher />
      </div>

      <div className="w-full max-w-sm flex flex-col items-center gap-6">
        {/* Wordmark */}
        <div className="flex flex-col items-center gap-1 select-none">
          <span className="text-2xl font-bold tracking-tight text-foreground">Qonshu</span>
          <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
            CRM
          </span>
        </div>

        <Card className="w-full shadow-sm">
          <CardHeader className="space-y-1 pb-4">
            <CardTitle className="text-2xl font-bold">{t("Sign in")}</CardTitle>
            <p className="text-sm text-muted-foreground">
              {t("Enter your credentials to access your workspace")}
            </p>
          </CardHeader>
          <CardContent>
            <form onSubmit={submit} className="flex flex-col gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="email">{t("Email")}</Label>
                <Input
                  id="email"
                  type="email"
                  placeholder="you@company.com"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="password">{t("Password")}</Label>
                <Input
                  id="password"
                  type="password"
                  placeholder="••••••••"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </div>
              <Button type="submit" className="w-full mt-1" disabled={loading}>
                {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {loading ? t("Signing in…") : t("Sign in")}
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
