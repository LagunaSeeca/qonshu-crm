// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { SortableHead, useTableSort } from "./sortable-head";

const DATA = [{ n: "Beta", q: 10 }, { n: "Alpha", q: 2 }, { n: "Gamma", q: null as number | null }];

function Demo() {
  const { rows, sort } = useTableSort(DATA, { n: (r) => r.n, q: (r) => r.q });
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <SortableHead sortKey="n" sort={sort}>Name</SortableHead>
          <SortableHead sortKey="q" sort={sort} align="right">Qty</SortableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (<TableRow key={r.n}><TableCell>{r.n}</TableCell><TableCell>{r.q}</TableCell></TableRow>))}
      </TableBody>
    </Table>
  );
}
const names = () => screen.getAllByRole("row").slice(1).map((r) => r.firstElementChild!.textContent);

describe("SortableHead", () => {
  it("cycles ascending, descending, original and sets aria-sort", () => {
    render(<Demo />);
    expect(names()).toEqual(["Beta", "Alpha", "Gamma"]);
    const th = screen.getByRole("columnheader", { name: "Name" });
    expect(th.getAttribute("aria-sort")).toBe("none");
    fireEvent.click(screen.getByRole("button", { name: "Name" }));
    expect(names()).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(th.getAttribute("aria-sort")).toBe("ascending");
    fireEvent.click(screen.getByRole("button", { name: "Name" }));
    expect(names()).toEqual(["Gamma", "Beta", "Alpha"]);
    expect(th.getAttribute("aria-sort")).toBe("descending");
    fireEvent.click(screen.getByRole("button", { name: "Name" }));
    expect(names()).toEqual(["Beta", "Alpha", "Gamma"]);
    expect(th.getAttribute("aria-sort")).toBe("none");
  });
  it("keeps blanks last when sorting descending", () => {
    render(<Demo />);
    const b = screen.getByRole("button", { name: "Qty" });
    fireEvent.click(b); fireEvent.click(b);
    expect(names()).toEqual(["Beta", "Alpha", "Gamma"]);
  });
});
