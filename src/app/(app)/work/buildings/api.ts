import type { MessageKey, Translator } from "@/lib/i18n/core";
import { serverText } from "@/lib/i18n/server-text";

// A thin fetch wrapper for the page's mutations. Never throws: a network failure is a result with
// status 0, so every caller renders an inline message instead of an unhandled rejection.

export type ApiResult = { ok: boolean; status: number; body: Record<string, unknown> | null };

export async function api(method: string, url: string, payload?: unknown): Promise<ApiResult> {
  try {
    const res = await fetch(url, {
      method,
      headers: payload === undefined ? undefined : { "Content-Type": "application/json" },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    let body: Record<string, unknown> | null = null;
    try {
      body = (await res.json()) as Record<string, unknown>;
    } catch {
      body = null;
    }
    return { ok: res.ok, status: res.status, body };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}

/** The server's own `message` (translated when we know it) when it sent one; otherwise a plain fallback. */
export function failureMessage(t: Translator, r: ApiResult, fallback: MessageKey): string {
  return serverText(t, r.body?.message, t(fallback));
}
