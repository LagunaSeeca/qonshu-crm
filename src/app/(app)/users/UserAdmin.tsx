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
import { UserPlus, Loader2, Users, KeyRound, Mail } from "lucide-react";

type Row = { id: string; email: string; name: string; role: string; status: string; teamName?: string | null };
type Team = { id: string; name: string };
type Account = { id: string; name: string };

// Every role this page can DISPLAY. Also the source of the role badge in the table, which is why
// ONBOARDING belongs here unconditionally: once one exists, every admin who can see the row has to
// see it labelled rather than as a raw enum value.
const ROLE_LABELS: Record<string, string> = {
  MEMBER: "Member",
  COMPANY_ADMIN: "Team Admin",
  ONBOARDING: "Onboarding",
  PARTNER_VIEWER: "Partner (read-only)",
};

// Which of them this actor may CREATE — a strictly smaller set, and the picker's `items` map.
//
// COMPANY_ADMIN and ONBOARDING are both owner-only, for the same reason: createUser() (users.ts
// rules 1 and 3) refuses a team admin either one, and an ONBOARDING login is company-wide, so a
// team admin minting one would be minting a role whose reach exceeds their own. Offering it to them
// here would only produce a 403 toast. Exported and pure so the rule can be asserted without
// rendering the dialog.
export function creatableRoles(isSuper: boolean): Record<string, string> {
  if (!isSuper) return { MEMBER: ROLE_LABELS.MEMBER, PARTNER_VIEWER: ROLE_LABELS.PARTNER_VIEWER };
  return {
    MEMBER: ROLE_LABELS.MEMBER,
    COMPANY_ADMIN: ROLE_LABELS.COMPANY_ADMIN,
    ONBOARDING: ROLE_LABELS.ONBOARDING,
    PARTNER_VIEWER: ROLE_LABELS.PARTNER_VIEWER,
  };
}

function roleBadge(role: string) {
  if (role === "COMPANY_ADMIN") return <Badge variant="default">{ROLE_LABELS[role] ?? role}</Badge>;
  return <Badge variant="secondary">{ROLE_LABELS[role] ?? role}</Badge>;
}

function statusBadge(status: string) {
  if (status === "ACTIVE") return <Badge className="bg-success/10 text-success border-success/20" variant="outline">Active</Badge>;
  return <Badge variant="outline" className="text-muted-foreground">Inactive</Badge>;
}

type Props = {
  initial: Row[];
  accounts?: Account[];
  /** The owner: may also create Team Admins, must choose a team, and sees a Team column. */
  isSuper?: boolean;
  teams?: Team[];
};

export function UserAdmin({ initial, accounts = [], isSuper = false, teams = [] }: Props) {
  const router = useRouter();
  const [rows, setRows] = useState(initial);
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
    if (pw.length < 8) return toast.error("Password must be at least 8 characters");
    if (pw !== pwConfirm) return toast.error("The two passwords don't match");
    setPwSaving(true);
    try {
      const r = await fetch(`/api/users/${pwTarget.id}/password`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: pw }),
      });
      if (r.ok) {
        closePasswordDialog();
        toast.success("Password reset — pass the new password to them directly");
        router.refresh();
      } else if (r.status === 400) {
        toast.error("Password must be at least 8 characters");
      } else if (r.status === 403) {
        toast.error("You're not allowed to change this user's password");
      } else if (r.status === 404) {
        toast.error("That user no longer exists or is out of your scope");
      } else {
        toast.error("Password reset failed");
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
        toast.success("Email updated — they sign in with the new address from now on");
        router.refresh();
      } else if (r.status === 400) {
        toast.error("Enter a valid email address");
      } else if (r.status === 403) {
        toast.error("You're not allowed to change this user's email");
      } else if (r.status === 404) {
        toast.error("That user no longer exists or is out of your scope");
      } else if (r.status === 409) {
        toast.error("That email is already in use");
      } else {
        toast.error("Email change failed");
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

  const roleItems = creatableRoles(isSuper);
  // A partner login belongs to a building, not a team, and ONBOARDING is teamless by design (its
  // buildings come from AccountAssignment rows) — createUser REJECTS a teamId for either, rather
  // than dropping it, so sending one would be a 400 and not a harmless extra field.
  const needsTeam = isSuper && role !== "PARTNER_VIEWER" && role !== "ONBOARDING";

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
        setRows((rs) => [...rs, { id: created.id, email: created.email, name: created.name ?? "", role: created.role, status: created.status, teamName: teams.find((t) => t.id === created.teamId)?.name ?? null }]);
        resetForm();
        setOpen(false);
        toast.success("User created — share the email/password with them directly");
      } else if (r.status === 409) {
        toast.error("A user with that email already exists");
      } else if (r.status === 403) {
        toast.error("Add user failed (forbidden)");
      } else {
        const body = await r.json().catch(() => ({}));
        toast.error(body?.error ?? "Add user failed");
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
        toast.success(`User ${next === "ACTIVE" ? "activated" : "deactivated"}`);
      } else {
        toast.error(r.status === 403 ? "Status change failed (forbidden)" : "Status change failed");
      }
    } finally {
      setToggling(null);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Users"
        subtitle={isSuper ? "Manage team admins, members and building representatives" : "Manage your team's members and building representatives"}
        action={
          <Button onClick={() => setOpen(true)}>
            <UserPlus className="mr-2 h-4 w-4" />
            Add user
          </Button>
        }
      />

      {rows.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-center rounded-lg border border-dashed border-border">
          <Users className="size-8 mb-2 opacity-40 text-muted-foreground" />
          <p className="text-muted-foreground text-sm">No users yet</p>
          <p className="text-xs text-muted-foreground mt-1">Add your first team member to get started</p>
        </div>
      ) : (
      <div className="rounded-md border overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Email</TableHead>
              <TableHead>Role</TableHead>
              {isSuper && <TableHead>Team</TableHead>}
              <TableHead>Status</TableHead>
              <TableHead className="w-[320px]"></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((u) => (
              <TableRow key={u.id}>
                <TableCell className="font-medium">{u.name || "—"}</TableCell>
                <TableCell className="text-muted-foreground">{u.email}</TableCell>
                <TableCell>{roleBadge(u.role)}</TableCell>
                {isSuper && <TableCell className="text-muted-foreground">{u.teamName ?? "—"}</TableCell>}
                <TableCell>{statusBadge(u.status)}</TableCell>
                <TableCell>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={toggling === u.id}
                      onClick={() => toggle(u.id, u.status)}
                    >
                      {toggling === u.id && <Loader2 className="mr-1 h-3 w-3 animate-spin" />}
                      {u.status === "ACTIVE" ? "Deactivate" : "Activate"}
                    </Button>
                    {canManageCredentials(u) && (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => { setPw(""); setPwConfirm(""); setPwTarget(u); }}
                        >
                          <KeyRound className="mr-1 h-3 w-3" />
                          Reset password
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => { setNewEmail(u.email); setEmailTarget(u); }}
                        >
                          <Mail className="mr-1 h-3 w-3" />
                          Change email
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
            <DialogTitle>Add user</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="new-user-name">Name <span aria-hidden="true">*</span></Label>
              <Input
                id="new-user-name"
                placeholder="Jane Doe"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-user-email">Email address <span aria-hidden="true">*</span></Label>
              <Input
                id="new-user-email"
                type="email"
                placeholder="colleague@company.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-user-password">Password <span aria-hidden="true">*</span></Label>
              <Input
                id="new-user-password"
                type="password"
                placeholder="Min 8 characters"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                minLength={8}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-user-role">Role</Label>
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
                <Label htmlFor="new-user-team">Team <span aria-hidden="true">*</span></Label>
                {teams.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No teams yet — create one first.</p>
                ) : (
                  <Select
                    items={Object.fromEntries(teams.map((t) => [t.id, t.name]))}
                    value={teamId}
                    onValueChange={(v) => setTeamId(v ?? "")}
                  >
                    <SelectTrigger id="new-user-team">
                      <SelectValue placeholder="Select a team" />
                    </SelectTrigger>
                    <SelectContent>
                      {teams.map((t) => (
                        <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
            )}
            {role === "PARTNER_VIEWER" && (
              <div className="space-y-1.5">
                <Label htmlFor="new-user-account">Building <span aria-hidden="true">*</span></Label>
                {accounts.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No buildings to assign yet — create an account first.</p>
                ) : (
                  <Select
                    items={Object.fromEntries(accounts.map((a) => [a.id, a.name]))}
                    value={accountId}
                    onValueChange={(v) => setAccountId(v ?? "")}
                  >
                    <SelectTrigger id="new-user-account">
                      <SelectValue placeholder="Select an account" />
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
              Cancel
            </Button>
            <Button
              onClick={createUser}
              disabled={creating || !name || !email || password.length < 8 || (role === "PARTNER_VIEWER" && !accountId) || (needsTeam && !teamId)}
            >
              {creating && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Create user
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={pwTarget !== null} onOpenChange={(o) => { if (!o) closePasswordDialog(); }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Reset password</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <p className="text-sm text-muted-foreground">
              Set a new password for {pwTarget?.name || pwTarget?.email}. You will need to pass it to them directly.
            </p>
            <div className="space-y-1.5">
              <Label htmlFor="reset-pw">New password <span aria-hidden="true">*</span></Label>
              <Input
                id="reset-pw"
                type="password"
                autoComplete="new-password"
                placeholder="Min 8 characters"
                value={pw}
                onChange={(e) => setPw(e.target.value)}
                aria-invalid={pwTooShort}
              />
              {pwTooShort && <p className="text-xs text-destructive">Password must be at least 8 characters.</p>}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="reset-pw-confirm">Confirm password <span aria-hidden="true">*</span></Label>
              <Input
                id="reset-pw-confirm"
                type="password"
                autoComplete="new-password"
                value={pwConfirm}
                onChange={(e) => setPwConfirm(e.target.value)}
                aria-invalid={pwMismatch}
              />
              {pwMismatch && <p className="text-xs text-destructive">The two passwords don&apos;t match.</p>}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closePasswordDialog}>Cancel</Button>
            <Button onClick={resetPassword} disabled={pwSaving || pw.length < 8 || pw !== pwConfirm}>
              {pwSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Reset password
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={emailTarget !== null} onOpenChange={(o) => { if (!o) closeEmailDialog(); }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Change email</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="change-email">Email address <span aria-hidden="true">*</span></Label>
              <Input
                id="change-email"
                type="email"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
              />
              {emailUnchanged && <p className="text-xs text-muted-foreground">That is already their email.</p>}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeEmailDialog}>Cancel</Button>
            <Button onClick={changeEmail} disabled={emailSaving || !emailTrimmed || emailUnchanged}>
              {emailSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Change email
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
