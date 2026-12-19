import { jaPhrases } from "@mimii/domain";
import { Fragment } from "react";

/**
 * Japanese text that breaks only between phrases (docs/design/ui-rules.md rule 1): a <wbr> at each phrase
 * boundary and `word-break: keep-all`, so Safari (no `auto-phrase`) breaks the same way. Server and client safe.
 */
export function Ja({ children, className }: { children: string | null | undefined; className?: string }) {
  if (!children) return null;
  const parts = jaPhrases(children);
  return (
    <span className={className ? `ja ${className}` : "ja"}>
      {parts.map((p, i) => (
        <Fragment key={i}>
          {i > 0 ? <wbr /> : null}
          {p}
        </Fragment>
      ))}
    </span>
  );
}
