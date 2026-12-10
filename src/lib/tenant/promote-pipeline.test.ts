import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { testPrisma, resetDb } from "@/test/db";
import { buildingKey, makeTeamWithUsers, su, uniq } from "@/test/fixtures";
import { seedTeamStages } from "./stages";
import { promoteProspect } from "./prospects";
import { ContactRequiredError } from "./leads";

const NEXT = { kind: "CALL" as const, title: "Follow up", dueAt: new Date(Date.UTC(2031, 0, 6, 11, 0)) };

describe("promoteProspect into the new pipeline", () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma.$disconnect());

  async function setup(contact: { contactName?: string; phone?: string } = {}) {
    const t = await makeTeamWithUsers({});
    await seedTeamStages(testPrisma, t.companyId, t.team.id);
    const name = uniq("B-");
    const prospect = await testPrisma.prospect.create({
      data: {
        companyId: t.companyId, teamId: t.team.id, ownerId: t.suMember.id, area: "Bayil", areaKey: "bayil",
        buildingName: name, buildingKey: buildingKey(name), ...contact,
      },
    });
    return { t, prospect };
  }

  it("lands the lead in the first OPEN stage (Contacted)", async () => {
    const { t, prospect } = await setup({ contactName: "C", phone: "+994500000000" });
    const { leadId } = await promoteProspect(testPrisma, t.suMember, prospect.id, NEXT);
    const lead = await testPrisma.lead.findUniqueOrThrow({ where: { id: leadId }, include: { stage: true } });
    expect(lead.stage.name).toBe("Contacted");
    expect(lead.stage.type).toBe("OPEN");
  });

  it("requires contact name + phone, from the prospect or the request", async () => {
    const { t, prospect } = await setup();
    const err = await promoteProspect(testPrisma, t.suMember, prospect.id, NEXT).catch((e) => e);
    expect(err).toBeInstanceOf(ContactRequiredError);
    expect(err.fields).toEqual(["contactName", "phone"]);
    const { leadId } = await promoteProspect(testPrisma, t.suMember, prospect.id, NEXT, { contactName: " Ali ", phone: "+994501112233" });
    const lead = await testPrisma.lead.findUniqueOrThrow({ where: { id: leadId } });
    expect([lead.contactName, lead.phone]).toEqual(["Ali", "+994501112233"]);
  });
});
