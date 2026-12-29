"use client";

import { type RefObject, useState } from "react";
import type { CheckReport, RecordResult, SourceView, Status } from "@/lib/types";
import { SOURCE_NAME, STATUS_NAME, diffAgainst, formatDuration, toMarkdown } from "@/lib/format";

const ORDER: Status[] = ["fix", "waiting", "unknown", "pass"];
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function headline(results: RecordResult[]): string {
  const n = (s: Status) => results.filter((r) => r.status === s).length;
  if (n("fix")) return `${count(n("fix"), "record needs", "records need")} a fix`;
  if (n("unknown")) return `${count(n("unknown"), "record", "records")} could not be checked`;
  if (n("waiting")) return "Nothing to fix, just wait";
  return results.length === 1 ? "The record is correct" : `All ${results.length} records are correct`;
}

interface Props { report: CheckReport; headingRef: RefObject<HTMLHeadingElement | null>; busy: boolean; onRecheck: () => void }

export function Report({ report, headingRef, busy, onRecheck }: Props) {
  const sorted = [...report.results].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
  const allPass = report.results.every((r) => r.status === "pass");
  return (
    <>
      <div className="report-head">
        <h2 ref={headingRef} tabIndex={-1}>{headline(report.results)}</h2>
        <p>
          {report.nameservers.length === 0
            ? <>No nameservers were found for <b>{report.zone}</b>. Check the spelling, and that the domain is still registered.</>
            : report.provider
              ? <>DNS for <b>{report.zone}</b> is managed at <a href={report.provider.url} target="_blank" rel="noreferrer">{report.provider.name}</a>. Changes made anywhere else have no effect.</>
              : <>DNS for <b>{report.zone}</b> is managed by {report.nameservers[0]}. Changes made anywhere else have no effect.</>}
          {allPass && " If Resend still shows them as pending, restart verification there."}
        </p>
        <div className="actions">
          <button className="secondary" onClick={onRecheck} aria-disabled={busy}>{busy ? "Checking records…" : "Check again"}</button>
          <CopyButton text={() => toMarkdown(report)} label="Copy report" className="quiet" />
        </div>
      </div>
      <ol className="listings">
        {sorted.map((r, i) => <Listing key={`${r.expected.type} ${r.fqdn} ${i}`} r={r} zone={report.zone} />)}
      </ol>
    </>
  );
}

function Listing({ r, zone }: { r: RecordResult; zone: string }) {
  const { diagnosis: d, expected: e } = r;
  const want = e.type === "MX" && e.priority !== undefined ? `${e.priority} ${e.value}` : e.value;
  const title = (
    <>
      <span className={`status ${r.status}`}>{STATUS_NAME[r.status]}</span>
      <span className="who"><b>{e.type}</b> {r.fqdn}</span>
    </>
  );
  if (r.status === "pass") {
    return (
      <li className="listing">
        <details>
          <summary>{title}</summary>
          <p>{d.detail}</p>
          <Sources sources={r.sources} />
        </details>
      </li>
    );
  }
  return (
    <li className="listing">
      <h3>{title}</h3>
      <p className="finding">{d.title}</p>
      <p>{d.detail}</p>
      {d.steps.length > 0 && <ol className="steps">{d.steps.map((s) => <li key={s}>{s}</li>)}</ol>}
      {r.status === "fix" && (
        <dl className="compare">
          <div>
            <dt>Name</dt>
            <dd><code>{r.host}</code>{r.host !== "@" && <span className="suffix">.{zone}</span>}</dd>
            <CopyButton text={() => r.host} label="Copy name" className="small" />
          </div>
          <div>
            <dt>Should be</dt>
            <dd><Diff text={want} other={d.found} kind="want" /></dd>
            <CopyButton text={() => e.value} label="Copy value" className="small" />
          </div>
          {d.found !== undefined && <div><dt>Found</dt><dd><Diff text={d.found} other={want} kind="found" /></dd></div>}
        </dl>
      )}
      <Sources sources={r.sources} />
    </li>
  );
}

function Diff({ text, other, kind }: { text: string; other?: string; kind: "want" | "found" }) {
  if (other === undefined) return <code>{text}</code>;
  const Mark = kind === "want" ? "ins" : "del";
  return <code>{diffAgainst(text, other).map((p, i) => (p.changed ? <Mark key={i}>{p.text}</Mark> : <span key={i}>{p.text}</span>))}</code>;
}

const STATE = { match: "Correct", different: "Different value", missing: "No record", unavailable: "No answer" } as const;

function ttlText(s: SourceView): string | null {
  if (s.ttl === undefined) return null;
  return s.source === "nameserver" ? `TTL is ${formatDuration(s.ttl)}` : `cached for ${formatDuration(s.ttl)} more`;
}

function Sources({ sources }: { sources: SourceView[] }) {
  return (
    <ul className="sources">
      {sources.map((s) => (
        <li key={s.source} className={s.state}>
          <span>{SOURCE_NAME[s.source]}</span>
          <b>{STATE[s.state]}</b>
          <small>{ttlText(s)}</small>
        </li>
      ))}
    </ul>
  );
}

function CopyButton({ text, label, className }: { text: () => string; label: string; className: string }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  async function copy() {
    try { await navigator.clipboard.writeText(text()); setState("done"); } catch { setState("failed"); }
    setTimeout(() => setState("idle"), 1800);
  }
  return (
    <button type="button" className={className} onClick={copy}>
      <span aria-live="polite">{state === "done" ? "Copied" : state === "failed" ? "Copy blocked" : label}</span>
    </button>
  );
}
