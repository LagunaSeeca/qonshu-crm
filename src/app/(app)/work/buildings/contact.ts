/** `tel:` wants digits and a leading +, not the "(012) 555-0101" the person typed. */
export function phoneHref(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, "")}`;
}
