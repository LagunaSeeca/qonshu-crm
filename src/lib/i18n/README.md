# Translating the UI

English is the key; Azerbaijani is the dictionary in `az/`. A key with no translation does not compile.

```tsx
const t = useT();              // client component, from "@/lib/i18n/client"
const t = await getT();        // server component or route, from "@/lib/i18n/server"

t("Open leads")
t("Assigned to {name}", { name })
t.n(count, "{count} lead", "{count} leads")
t.num(1234)                    // "1,234" / "1 234"
t.dyn(stage.name)              // text that comes from the database or the server
fmtBaku(value, "date", t.locale)
formatMoney(amount, { locale: t.locale })
monthName(month, t.locale)     // never toLocaleDateString / Intl with a hard-coded language
```

## Rules

- **Whole sentences.** Never join translated fragments: word order and suffixes differ. Write one key per variant, or use a placeholder.
- **Do not attach a suffix to a placeholder.** Azerbaijani endings follow vowel harmony, so `{name}ə` is wrong for half of all names. Rephrase: `Məsul şəxs: {name}`.
- **Module-level label maps** hold the English key (typed `MessageKey`) and are translated where they are rendered: `t(LABELS[x])`. Calling `t` at module level is impossible, since the language is per request.
- **Only what people read** is translated: labels, placeholders, `aria-label`, `title`, toasts, empty states, errors. Never enum values, URL params, or anything compared in code.
- **Names people typed** (buildings, people, notes, custom fields) stay as typed. Default stage names and built-in checklist steps are translated through `t.dyn`, with entries in `az/data.ts`.
- Check `az/common.ts` first. The same key must have the same translation in every area.

## Terms

| English | Azerbaijani |
|---|---|
| Building(s) | Bina(lar) |
| Partner Buildings (the Account section, nav and page) | Tərəfdaş binalar |
| Users (everyone registered in the partner system) | İstifadəçilər |
| Lead(s) | Lid(lər) |
| Stage / Pipeline | Mərhələ / Satış mərhələləri |
| New, Contacted, Qualified | Yeni, Əlaqə saxlanılıb, Uyğundur |
| Proposal, Negotiation | Təklif, Danışıqlar |
| Won, Lost, Open | Qazanılıb, İtirilib, Açıq |
| Task, Meeting, Call, Visit | Tapşırıq, Görüş, Zəng, Ziyarət |
| My Work | İşlərim |
| Board (the My Work view) | Lövhə |
| Plan (a trip to an area), Plans | Plan, Planlar |
| To do, In progress, Done (work status) | Görüləcək, İcrada, Tamamlanıb |
| Plan buildings | Binaları planla |
| Building manager | Bina üzrə menecer |
| Owner / person in charge | Məsul şəxs |
| Assignee(s) | Təyin olunmuş şəxs(lər) |
| Contact person | Əlaqədar şəxs |
| Apartment, Resident | Mənzil, Sakin |
| App users | Tətbiq istifadəçiləri |
| Penetration | Əhatə dərəcəsi |
| Settlements | Hesablaşmalar |
| Collected, Transferred, Owed | Yığılıb, Köçürülüb, Ödəniləcək |
| Service fee | Xidmət haqqı |
| Debt, Payment | Borc, Ödəniş |
| Dashboard, Analytics, Reports | İdarə paneli, Analitika, Hesabatlar |
| Objective, Key result, Quarter | Hədəf, Əsas nəticə, Rüb |
| Target, Actual | Plan, Fakt |
| Onboarding | Qoşulma |
| Super Admin, Team Admin | Super admin, Komanda rəhbəri |
| Sales Manager, Support | Satış meneceri, Dəstək |
| Partner (login) | Partnyor |

Buttons use the short imperative (`Yadda saxla`, `Əlavə et`); sentences address the reader formally (`siz`).
