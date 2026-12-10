import { cookies } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { createTranslator, DEFAULT_LOCALE, LOCALE_COOKIE, parseLocale, type Locale, type Translator } from "./core";

// For server components and route handlers. The language lives in a cookie, not in the URL: every
// page here is behind a login, so there is nothing for a per-language URL to serve.
export async function getLocale(): Promise<Locale> {
  try {
    return parseLocale((await cookies()).get(LOCALE_COOKIE)?.value);
  } catch (e) {
    // Next signals "this page is dynamic" by throwing; that one must get through. What is left is
    // "called outside a request", i.e. a unit test invoking a route handler directly.
    unstable_rethrow(e);
    return DEFAULT_LOCALE;
  }
}

export async function getT(): Promise<Translator> {
  return createTranslator(await getLocale());
}
