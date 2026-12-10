import { Fragment, type ReactNode } from "react";

/**
 * A translated sentence with ELEMENTS in its placeholders: `rich(t("Quarter score {score}"), { score: <b>80%</b> })`.
 * Keeps the sentence whole in the dictionary, so a translation may put the bold part anywhere.
 * Pure (no hooks), so server and client components can both use it.
 */
export function rich(text: string, parts: Record<string, ReactNode>): ReactNode {
  return text.split(/(\{\w+\})/g).map((piece, i) => {
    const name = /^\{(\w+)\}$/.exec(piece)?.[1];
    return <Fragment key={i}>{name && Object.hasOwn(parts, name) ? parts[name] : piece}</Fragment>;
  });
}
