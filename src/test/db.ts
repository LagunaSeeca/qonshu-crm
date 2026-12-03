import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

function createTestPrismaClient(): PrismaClient {
  const url = process.env.DATABASE_URL_TEST;
  if (!url) throw new Error("DATABASE_URL_TEST environment variable is not set");
  const adapter = new PrismaPg({ connectionString: url });
  return new PrismaClient({ adapter });
}

export const testPrisma = createTestPrismaClient();

export async function resetDb() {
  // FIRST, and never relying on a cascade: PartnerLinkAudit is deliberately built to SURVIVE the
  // deletion of its account, its company and its actor (nullable accountId with SET NULL, bare
  // companyId/actorId columns, no cascade into the table from anywhere). That durability means
  // nothing else here clears it, so without this line its rows leak into every later test file.
  await testPrisma.partnerLinkAudit.deleteMany();
  await testPrisma.accountFieldValue.deleteMany();
  await testPrisma.accountFieldDef.deleteMany();
  await testPrisma.serviceFee.deleteMany();
  await testPrisma.settlementEntry.deleteMany();
  await testPrisma.accountAttachment.deleteMany();
  await testPrisma.accountAsk.deleteMany();
  await testPrisma.accountTask.deleteMany();
  await testPrisma.accountActivity.deleteMany();
  // Both cascade from account.deleteMany() below, so these two lines are not strictly required —
  // but every other account child is cleared explicitly here, and relying on an implicit cascade
  // for an AUTHORIZATION table (an AccountAssignment row is what grants a user access to a
  // building) is the kind of implicitness that makes a leaked fixture row look like a code bug.
  await testPrisma.onboardingStep.deleteMany();
  await testPrisma.accountAssignment.deleteMany();
  // Must precede User: Account.accountManagerId is now a real RESTRICT relation to User, so a
  // surviving account blocks the deletion of the user who manages it.
  await testPrisma.account.deleteMany();
  await testPrisma.attachment.deleteMany();
  // Must precede User and Team: PlanEntry.ownerId and PlanEntry.teamId are RESTRICT (they are the
  // row's whole visibility, so a dangling one would be work in nobody's scope), which means a
  // surviving plan entry blocks the deletion of its owner and of its team. Nothing cascades it in
  // except Company, which is deleted last.
  // Prospects BEFORE user/team: ProspectAttempt cascades from Prospect, but Prospect and
  // ProspectPlan hold their owner and team with RESTRICT, so a single leftover row makes the
  // user.deleteMany() and team.deleteMany() below fail — in every LATER test file, not this one,
  // which is the hardest kind of failure to trace back.
  await testPrisma.prospectAttempt.deleteMany();
  await testPrisma.prospect.deleteMany();
  await testPrisma.prospectPlan.deleteMany();
  await testPrisma.planEntry.deleteMany();
  await testPrisma.task.deleteMany();
  await testPrisma.activity.deleteMany();
  await testPrisma.lead.deleteMany();
  await testPrisma.stage.deleteMany();
  await testPrisma.invitation.deleteMany();
  await testPrisma.user.deleteMany();
  // Must follow Lead, Account, Stage, AccountFieldDef and User: Lead.teamId and Account.teamId
  // are RESTRICT, so a team still holding either cannot be deleted.
  await testPrisma.team.deleteMany();
  // Must precede Company, and both lines are explicit for the same reason OnboardingStep and
  // AccountAssignment above are: OkrKeyResult cascades from OkrObjective and both cascade from
  // Company, so the company.deleteMany() below would clear them — but an OKR row is a COMPANY-WIDE
  // row with no team, owner or account to tie it to a fixture, so a leaked one is invisible until
  // it turns up in another file's board as a phantom objective with somebody else's score. Key
  // results first: relying on the objective cascade here would make the order look arbitrary.
  await testPrisma.okrKeyResult.deleteMany();
  await testPrisma.okrObjective.deleteMany();
  await testPrisma.company.deleteMany();
}
