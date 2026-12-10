import { cookies } from "next/headers";
import { createTranslator, DEFAULT_LOCALE, LOCALE_COOKIE, parseLocale, type Locale, type Translator } from "./core";

// For server components and route handlers. The language lives in a cookie, not in the URL: every
// page here is behind a login, so there is nothing for a per-language URL to serve.
export async function getLocale(): Promise<Locale> {
  try {
    return parseLocale((await cookies()).get(LOCALE_COOKIE)?.value);
  } catch (e) {
    // Only "called outside a request scope" is ours to absorb: a unit test invoking a page or route
    // handler directly. Anything else must get through, above all the throw by which Next marks a
    // page as dynamic. (Matched on the message, so tests that mock next/navigation keep working.)
    if (!(e instanceof Error && e.message.includes("outside a request scope"))) throw e;
    return DEFAULT_LOCALE;
  }
}

export async function getT(): Promise<Translator> {
  return createTranslator(await getLocale());
}
