// Who is on a lead, in one line: the person in charge first, then the others. Long lists are cut to
// "+N" so a card or a table row stays one line high; the full list is in the tooltip.
const SHOWN = 1;

export function LeadPeople({ ownerName, assignees = [] }: {
  ownerName: string; assignees?: { id: string; name: string }[];
}) {
  const others = assignees.map((a) => a.name);
  const hidden = others.length - SHOWN;
  const all = [ownerName, ...others].join(", ");
  return (
    <span className="flex min-w-0 items-center gap-1" title={all}>
      <span className="truncate">{[ownerName, ...others.slice(0, SHOWN)].join(", ")}</span>
      {hidden > 0 && (
        <span className="shrink-0 rounded-full bg-muted px-1.5 text-[10px] font-medium" aria-label={all}>+{hidden}</span>
      )}
    </span>
  );
}
