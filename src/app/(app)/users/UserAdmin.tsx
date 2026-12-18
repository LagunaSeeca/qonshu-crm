"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { PageHeader } from "@/components/PageHeader";
import { useT } from "@/lib/i18n/client";
import { createTranslator, type MessageKey, type Translator } from "@/lib/i18n/core";
import { SortableHead, useTableSort } from "@/components/ui/sortable-head";
import { serverText } from "@/lib/i18n/server-text";
import { UserPlus, Loader2, Users, KeyRound, Mail } from "lucide-react";

type Row = { id: string; email: string; name: string; role: string; status: string; teamName?: string | null };
type Team = { id: string; name: string };
type Account = { id: string; name: string };

// Every role this page can DISPLAY. Also the source of the role badge in the table, which is why
// ONBOARDING belongs here unconditionally: once one exists, every admin who can see the row has to
// see it labelled rather than as a raw enum value.
const ROLE_LABELS = {
  MEMBER: "Member",
  COMPANY_ADMIN: "Team Admin",
  ONBOARDING: "Onboarding",
  SUPPORT: "Support",
  PARTNER_VIEWER: "Partner (read-only)",
} as const satisfies Record<string, MessageKey>;
const roleLabel = (t: Translator, role: string) => (role in ROLE_LABELS ? t(ROLE_LABELS[role as keyof typeof ROLE_LABELS]) : role);

// Which of them this actor may CREATE — a strictly smaller set, and the picker's `items` map.
//
// COMPANY_ADMIN, ONBOARDING and SUPPORT are owner-only, for the same reason: createUser() (users.ts
// rules 1, 3 and 4) refuses a team admin all three, and the last two are company-wide, so a
// team admin minting one would be minting a role whose reach exceeds their own. Offering it to them
// here would only produce a 403 toast. Exported and pure so the rule can be asserted without
// rendering the dialog.
export function creatableRoles(isSuper: boolean, t: Translator = createTranslator("en")): Record<string, string> {
  if (!isSuper) {
    return {
      MEMBER: t(ROLE_LABELS.MEMBER), PARTNER_VIEWER: t(ROLE_LABELS.PARTNER_VIEWER),
    };
  }
  return {
    MEMBER: t(ROLE_LABELS.MEMBER),
    COMPANY_ADMIN: t(ROLE_LABELS.COMPANY_ADMIN),
    ONBOARDING: t(ROLE_LABELS.ONBOARDING),
    SUPPORT: t(ROLE_LABELS.SUPPORT),
    PARTNER_VIEWER: t(ROLE_LABELS.PARTNER_VIEWER),
  };
}

function roleBadge(t: Translator, role: string) {
  if (role === "COMPANY_ADMIN") return <Badge variant="default">{roleLabel(t, role)}</Badge>;
  return <Badge variant="secondary">{roleLabel(t, role)}</Badge>;
}

function statusBadge(t: Translator, status: string) {
  if (status === "ACTIVE") return <Badge className="bg-success/10 text-success border-success/20" variant="outline">{t("Active")}</Badge>;
  return <Badge variant="outline" className="text-muted-foreground">{t("Inactive")}</Badge>;
}

type Props = {
  initial: Row[];
  accounts?: Account[];
  /** The owner: may also create Team Admins, must choose a team, and sees a Team column. */
  isSuper?: boolean;
  teams?: Team[];
};

export function UserAdmin({ initial, accounts = [], isSuper = false, teams = [] }: Props) {
  const t = useT();
  const router = useRouter();
  const [rows, setRows] = useState(initial);
  const { rows: sortedRows, sort } = useTableSort(rows, {
    name: (u) => u.name,
    email: (u) => u.email,
    role: (u) => roleLabel(t, u.role),
    team: (u) => u.teamName,
    status: (u) => (u.status === "ACTIVE" ? t("Active") : t("Inactive")),
  });
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState("MEMBER");
  const [accountId, setAccountId] = useState("");
  const [teamId, setTeamId] = useState("");
  const [creating, setCreating] = useState(false);
  const [toggling, setToggling] = useState<string | null>(null);

  // Credential dialogs. The page itself is admin-only (page.tsx redirects everyone else), so every
  // viewer of this component may use them; the only per-row refusal is the owner's login, which a
  // team admin may not touch — that row simply gets no controls (see canManageCredentials).
  const [pwTarget, setPwTarget] = useState<Row | null>(null);
  const [pw, setPw] = useState("");
  const [pwConfirm, setPwConfirm] = useState("");
  const [pwSaving, setPwSaving] = useState(false);
  const [emailTarget, setEmailTarget] = useState<Row | null>(null);
  const [newEmail, setNewEmail] = useState("");
  const [emailSaving, setEmailSaving] = useState(false);

  const canManageCredentials = (u: Row) => isSuper || u.role !== "SUPER_ADMIN";

  function closePasswordDialog() {
    // Wipe the secret the moment the dialog closes — nothing of it may outlive the dialog.
    setPwTarget(null);
    setPw("");
    setPwConfirm("");
  }

  const pwTooShort = pw.length > 0 && pw.length < 8;
  const pwMismatch = pwConfirm.length > 0 && pw !== pwConfirm;

  async function resetPassword() {
    if (!pwTarget) return;
    if (pw.length < 8) return toast.error(t("Password must be at least 8 characters"));
    if (pw !== pwConfirm) return toast.error(t("The two passwords don't match"));
    setPwSaving(true);
    try {
      const r = await fetch(`/api/users/${pwTarget.id}/password`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: pw }),
      });
      if (r.ok) {
        closePasswordDialog();
        toast.success(t("Password reset — pass the new password to them directly"));
        router.refresh();
      } else if (r.status === 400) {
        toast.error(t("Password must be at least 8 characters"));
      } else if (r.status === 403) {
        toast.error(t("You're not allowed to change this user's password"));
      } else if (r.status === 404) {
        toast.error(t("That user no longer exists or is out of your scope"));
      } else {
        toast.error(t("Password reset failed"));
      }
    } finally {
      setPwSaving(false);
    }
  }

  function closeEmailDialog() {
    setEmailTarget(null);
    setNewEmail("");
  }

  const emailTrimmed = newEmail.trim();
  const emailUnchanged = !!emailTarget && emailTrimmed.toLowerCase() === emailTarget.email.toLowerCase();

  async function changeEmail() {
    if (!emailTarget || !emailTrimmed || emailUnchanged) return;
    const target = emailTarget;
    setEmailSaving(true);
    try {
      const r = await fetch(`/api/users/${target.id}/email`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: emailTrimmed }),
      });
      if (r.ok) {
        const updated = await r.json().catch(() => ({}));
        const saved = typeof updated?.email === "string" ? updated.email : emailTrimmed;
        setRows((rs) => rs.map((x) => (x.id === target.id ? { ...x, email: saved } : x)));
        closeEmailDialog();
        toast.success(t("Email updated — they sign in with the new address from now on"));
        router.refresh();
      } else if (r.status === 400) {
        toast.error(t("Enter a valid email address"));
      } else if (r.status === 403) {
        toast.error(t("You're not allowed to change this user's email"));
      } else if (r.status === 404) {
        toast.error(t("That user no longer exists or is out of your scope"));
      } else if (r.status === 409) {
        toast.error(t("That email is already in use"));
      } else {
        toast.error(t("Email change failed"));
      }
    } finally {
      setEmailSaving(false);
    }
  }

  function resetForm() {
    setName("");
    setEmail("");
    setPassword("");
    setRole("MEMBER");
    setAccountId("");
    setTeamId("");
  }

  const roleItems = creatableRoles(isSuper, t);
  // A partner login belongs to a building, not a team, and ONBOARDING and SUPPORT are teamless by
  // design (buildings come from AccountAssignment rows, or are all of them) — createUser REJECTS a teamId for them, rather
  // than dropping it, so sending one would be a 400 and not a harmless extra field.
  const needsTeam = isSuper && role !== "PARTNER_VIEWER" && role !== "ONBOARDING" && role !== "SUPPORT";

  async function createUser() {
    setCreating(true);
    try {
      const body: { name: string; email: string; password: string; role: string; accountId?: string; teamId?: string } = {
        name, email, password, role,
      };
      if (role === "PARTNER_VIEWER") body.accountId = accountId;
      // A team admin's own team is implied by the server; only the owner names one.
      else if (needsTeam) body.teamId = teamId;
      const r = await fetch("/api/users", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (r.ok) {
        const created = await r.json();
        setRows((rs) => [...rs, { id: created.id, email: created.email, name: created.name ?? "", role: created.role, status: created.status, teamName: teams.find((tm) => tm.id === created.teamId)?.name ?? null }]);
        resetForm();
        setOpen(false);
        toast.success(t("User created — share the email/password with them directly"));
      } else if (r.status === 409) {
        toast.error(t("A user with that email already exists"));
      } else if (r.status === 403) {
        toast.error(t("Add user failed (forbidden)"));
      } else {
        const body = await r.json().catch(() => ({}));
        toast.error(serverText(t, body?.error, t("Add user failed")));
      }
    } finally {
      setCreating(false);
    }
  }

  async function toggle(id: string, status: string) {
    const next = status === "ACTIVE" ? "INACTIVE" : "ACTIVE";
    setToggling(id);
    try {
      const r = await fetch(`/api/users/${id}/status`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: next }),
      });
      if (r.ok) {
        setRows((rs) => rs.map((x) => (x.id === id ? { ...x, status: next } : x)));
        toast.success(next === "ACTIVE" ? t("User activated") : t("User deactivated"));
      } else {
        toast.error(r.status === 403 ? t("Status change failed (forbidden)") : t("Status change failed"));
      }
    } finally {
      setToggling(null);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("Users")}
        subtitle={isSuper ? t("Manage team admins, members and building representatives") : t("Manage your team's members and building representatives")}
        action={
          <Button onClick={() => setOpen(true)}>
            <UserPlus className="mr-2 h-4 w-4" />
            {t("Add user")}
          </Button>
        }
      />

      {rows.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-center rounded-lg border border-dashed border-border">
          <Users className="size-8 mb-2 opacity-40 text-muted-foreground" />
          <p className="text-muted-foreground text-sm">{t("No users yet")}</p>
          <p className="text-xs text-muted-foreground mt-1">{t("Add your first team member to get started")}</p>
        </div>
      ) : (
      <div className="rounded-md border overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <SortableHead sortKey="name" sort={sort}>{t("Name")}</SortableHead>
              <SortableHead sortKey="email" sort={sort}>{t("Email")}</SortableHead>
              <SortableHead sortKey="role" sort={sort}>{t("Role")}</SortableHead>
              {isSuper && <SortableHead sortKey="team" sort={sort}>{t("Team")}</SortableHead>}
              <SortableHead sortKey="status" sort={sort}>{t("Status")}</SortableHead>
              <TableHead className="w-[320px]"></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sortedRows.map((u) => (
              <TableRow key={u.id}>
                <TableCell className="font-medium">{u.name || "—"}</TableCell>
                <TableCell className="text-muted-foreground">{u.email}</TableCell>
                <TableCell>{roleBadge(t, u.role)}</TableCell>
                {isSuper && <TableCell className="text-muted-foreground">{u.teamName ?? "—"}</TableCell>}
                <TableCell>{statusBadge(t, u.status)}</TableCell>
                <TableCell>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={toggling === u.id}
                      onClick={() => toggle(u.id, u.status)}
                    >
                      {toggling === u.id && <Loader2 className="mr-1 h-3 w-3 animate-spin" />}
                      {u.status === "ACTIVE" ? t("Deactivate") : t("Activate")}
                    </Button>
                    {canManageCredentials(u) && (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => { setPw(""); setPwConfirm(""); setPwTarget(u); }}
                        >
                          <KeyRound className="mr-1 h-3 w-3" />
                          {t("Reset password")}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => { setNewEmail(u.email); setEmailTarget(u); }}
                        >
                          <Mail className="mr-1 h-3 w-3" />
                          {t("Change email")}
                        </Button>
                      </>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("Add user")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="new-user-name">{t("Name")} <span aria-hidden="true">*</span></Label>
              <Input
                id="new-user-name"
                placeholder={t("Jane Doe")}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-user-email">{t("Email address")} <span aria-hidden="true">*</span></Label>
              <Input
                id="new-user-email"
                type="email"
                placeholder={t("colleague@company.com")}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-user-password">{t("Password")} <span aria-hidden="true">*</span></Label>
              <Input
                id="new-user-password"
                type="password"
                placeholder={t("Min 8 characters")}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                minLength={8}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-user-role">{t("Role")}</Label>
              <Select
                items={roleItems}
                value={role}
                onValueChange={(v) => {
                  setRole(v ?? "MEMBER");
                  setAccountId("");
                  setTeamId("");
                }}
              >
                <SelectTrigger id="new-user-role">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(roleItems).map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {needsTeam && (
              <div className="space-y-1.5">
                <Label htmlFor="new-user-team">{t("Team")} <span aria-hidden="true">*</span></Label>
                {teams.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t("No teams yet — create one first.")}</p>
                ) : (
                  <Select
                    items={Object.fromEntries(teams.map((tm) => [tm.id, tm.name]))}
                    value={teamId}
                    onValueChange={(v) => setTeamId(v ?? "")}
                  >
                    <SelectTrigger id="new-user-team">
                      <SelectValue placeholder={t("Select a team")} />
                    </SelectTrigger>
                    <SelectContent>
                      {teams.map((tm) => (
                        <SelectItem key={tm.id} value={tm.id}>{tm.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
            )}
            {role === "PARTNER_VIEWER" && (
              <div className="space-y-1.5">
                <Label htmlFor="new-user-account">{t("Building")} <span aria-hidden="true">*</span></Label>
                {accounts.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t("No buildings to assign yet — create a building first.")}</p>
                ) : (
                  <Select
                    items={Object.fromEntries(accounts.map((a) => [a.id, a.name]))}
                    value={accountId}
                    onValueChange={(v) => setAccountId(v ?? "")}
                  >
                    <SelectTrigger id="new-user-account">
                      <SelectValue placeholder={t("Select a building")} />
                    </SelectTrigger>
                    <SelectContent>
                      {accounts.map((a) => (
                        <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t("Cancel")}
            </Button>
            <Button
              onClick={createUser}
              disabled={creating || !name || !email || password.length < 8 || (role === "PARTNER_VIEWER" && !accountId) || (needsTeam && !teamId)}
            >
              {creating && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {t("Create user")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={pwTarget !== null} onOpenChange={(o) => { if (!o) closePasswordDialog(); }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("Reset password")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <p className="text-sm text-muted-foreground">
              {t("Set a new password for {who}. You will need to pass it to them directly.", { who: pwTarget?.name || pwTarget?.email || "" })}
            </p>
            <div className="space-y-1.5">
              <Label htmlFor="reset-pw">{t("New password")} <span aria-hidden="true">*</span></Label>
              <Input
                id="reset-pw"
                type="password"
                autoComplete="new-password"
                placeholder={t("Min 8 characters")}
                value={pw}
                onChange={(e) => setPw(e.target.value)}
                aria-invalid={pwTooShort}
              />
              {pwTooShort && <p className="text-xs text-destructive">{t("Password must be at least 8 characters.")}</p>}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="reset-pw-confirm">{t("Confirm password")} <span aria-hidden="true">*</span></Label>
              <Input
                id="reset-pw-confirm"
                type="password"
                autoComplete="new-password"
                value={pwConfirm}
                onChange={(e) => setPwConfirm(e.target.value)}
                aria-invalid={pwMismatch}
              />
              {pwMismatch && <p className="text-xs text-destructive">{t("The two passwords don't match.")}</p>}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closePasswordDialog}>{t("Cancel")}</Button>
            <Button onClick={resetPassword} disabled={pwSaving || pw.length < 8 || pw !== pwConfirm}>
              {pwSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {t("Reset password")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={emailTarget !== null} onOpenChange={(o) => { if (!o) closeEmailDialog(); }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("Change email")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="change-email">{t("Email address")} <span aria-hidden="true">*</span></Label>
              <Input
                id="change-email"
                type="email"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
              />
              {emailUnchanged && <p className="text-xs text-muted-foreground">{t("That is already their email.")}</p>}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeEmailDialog}>{t("Cancel")}</Button>
            <Button onClick={changeEmail} disabled={emailSaving || !emailTrimmed || emailUnchanged}>
              {emailSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {t("Change email")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
