// The fixed, company-wide post-contract onboarding checklist. A code constant on purpose: no DB
// table, no admin UI. Seeding (onboarding-seed.ts) copies these rows onto an Account the first
// time it becomes ACTIVE; OnboardingStep.templateKey stores `key`.

// The payment-contract step is CONDITIONAL. It is always seeded, but whether it applies is DERIVED
// at read time from Account.takesOnlinePayments (false => "not applicable" and excluded from
// progress), so changing the flag later can never leave a stale row behind.
export const PAYMENT_STEP_KEY = "PAYMENT_PROVIDER_CONTRACT";

export type OnboardingTemplateStep = { key: string; title: string };

// Keys are STABLE IDS, not labels: OnboardingStep.templateKey stores them and production already has
// seeded rows, so a key is kept whenever a step's meaning is unchanged (even if its title is
// reworded - WHATSAPP_VIDEO is the example) so old rows keep their done/assignee/note state.
//
// DATA ENTRY IS FIVE STEPS, NOT ONE, on purpose. With a single "enter the data" tick, a building
// with only residents typed in looks identical to one nobody has touched, and the whole job has to
// belong to one person. One tickable step per category makes partial progress visible on the
// checklist and lets each category be assigned to a different staff member.
export const ONBOARDING_TEMPLATE: readonly OnboardingTemplateStep[] = [
  {
    key: "COLLECT_BUILDING_DATA",
    title: "Collect the building's apartment and building data",
  },
  {
    key: PAYMENT_STEP_KEY,
    title: "Sign contract between the building and the payment processor (online payments only)",
  },
  { key: "ENTER_RESIDENTS", title: "Enter residents into the admin dashboard" },
  { key: "ENTER_APARTMENTS", title: "Enter apartments into the admin dashboard" },
  { key: "ENTER_PARKING", title: "Enter parking into the admin dashboard" },
  { key: "ENTER_DEBT_PAYMENTS", title: "Enter debt & payment data into the admin dashboard" },
  {
    key: "ENTER_NON_RESIDENTIAL",
    title: "Enter non-residential objects into the admin dashboard",
  },
  { key: "TRAIN_MANAGERS", title: "Train the building manager on the admin dashboard" },
  {
    key: "RESIDENT_SMS",
    title: "Send an SMS to all residents announcing Qonshu is starting",
  },
  {
    key: "WHATSAPP_VIDEO",
    title: "Send residents the how-to video and text message",
  },
];

// Template keys that no longer exist in ONBOARDING_TEMPLATE but may still be on seeded rows.
// ENTER_ADMIN_DATA (single "enter the building's data" step) was replaced by the five ENTER_* steps.
export const RETIRED_TEMPLATE_KEYS: readonly string[] = ["ENTER_ADMIN_DATA"];

/** True when a step with this key counts toward progress for the given flag value. */
export function isStepApplicable(
  templateKey: string | null,
  takesOnlinePayments: boolean | null,
): boolean {
  return !(templateKey === PAYMENT_STEP_KEY && takesOnlinePayments === false);
}
