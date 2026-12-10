"use client";

import { useRouter } from "next/navigation";
import { Languages } from "lucide-react";
import { useLocale, useT } from "@/lib/i18n/client";
import { LOCALES, LOCALE_COOKIE, LOCALE_NAMES, type Locale } from "@/lib/i18n/core";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const ONE_YEAR = 60 * 60 * 24 * 365;

export function LanguageSwitcher() {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();

  function choose(next: Locale) {
    if (next === locale) return;
    document.cookie = `${LOCALE_COOKIE}=${next}; path=/; max-age=${ONE_YEAR}; samesite=lax`;
    // refresh, not reload: the server re-renders in the new language and the client keeps its
    // state, so switching halfway through a form does not empty it.
    router.refresh();
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t("Language")}
        className="flex items-center gap-1.5 h-8 px-2 rounded-md text-xs font-medium uppercase text-muted-foreground hover:text-foreground hover:bg-accent/10 transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
      >
        <Languages size={16} aria-hidden="true" />
        {locale}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        <DropdownMenuRadioGroup value={locale} onValueChange={(v) => choose(v as Locale)}>
          {LOCALES.map((l) => (
            <DropdownMenuRadioItem key={l} value={l} lang={l} className="cursor-pointer">
              {LOCALE_NAMES[l]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
