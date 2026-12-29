"use client";

import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import type { CheckReport } from "@/lib/types";
import { normalizeDomain, toFqdn } from "@/lib/names";
import { parseRecords } from "@/lib/parse";
import { Report } from "./Report";

// Real public records of resend.com, with a wrong region and a record that does not exist.
const EXAMPLE_DOMAIN = "resend.com";
const EXAMPLE = `MX\tsend\tfeedback-smtp.eu-west-1.amazonses.com\tAuto\t10
TXT\tsend\tv=spf1 include:amazonses.com ~all\tAuto
TXT\tresend._domainkey\tp=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDDQwODZs5a8LsLOM0cdArfFPsfhC4XrH9mwbUavNr3lKFMzXYVnUb3Qj/IMT2r7+S3+towPp2tGtXfIWD9KVSgH/pDWxzKHNpCB6caJIZNb564BTKd3bza30mQvlJw5WvdWqyhBm09oBwI6rO2SNLgeIs4HXKYLQoqSMiKUCeq0wIDAQAB\tAuto
CNAME\tlisted-example\tlinks1.resend-dns.com\tAuto`;

export function Checker() {
  const [domain, setDomain] = useState("");
  const [text, setText] = useState("");
  const [report, setReport] = useState<CheckReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const domainRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const resultRef = useRef<HTMLHeadingElement>(null);

  const parsed = useMemo(() => parseRecords(text), [text]);
  const typed = domain.trim() || parsed.domain || "";
  const clean = normalizeDomain(typed);
  const domainError = tried && !clean ? "Enter the domain you added in Resend, such as example.com." : null;
  const textError = tried && !text.trim() ? "Paste the records from your domain's page in Resend." : null;

  useEffect(() => {
    if (report) resultRef.current?.focus();
  }, [report]);

  async function check(d: string, input: string) {
    setTried(true);
    setError(null);
    const { records, domain: fromPaste } = parseRecords(input);
    const target = normalizeDomain(d.trim() || fromPaste || "");
    if (!target) return domainRef.current?.focus();
    if (!records.length) return textRef.current?.focus();
    setBusy(true);
    try {
      const res = await fetch("/api/check", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ domain: target, records }), signal: AbortSignal.timeout(45_000),
      });
      const body = await res.json().catch(() => null);
      if (res.status === 429) throw new Error("Too many checks in a short time. Wait a minute, then try again.");
      if (!res.ok || !body) throw new Error(body?.error ?? "The check could not finish. Try again.");
      setReport(body as CheckReport);
    } catch (err) {
      const offline = err instanceof TypeError || (err instanceof DOMException);
      setError(offline ? "No response from the server. Check your connection and try again." : (err as Error).message);
    } finally { setBusy(false); }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!busy) void check(domain, text);
  }

  function example() {
    setDomain(EXAMPLE_DOMAIN);
    setText(EXAMPLE);
    void check(EXAMPLE_DOMAIN, EXAMPLE);
  }

  return (
    <div className="book">
      <header className="entry-page">
        <h1>Are your Resend records listed?</h1>
        <p className="lede">Paste the DNS records Resend gave you. This compares them with what the internet can see, and tells you what to change.</p>

        <form onSubmit={submit} noValidate>
          <label htmlFor="domain">Domain</label>
          <input ref={domainRef} id="domain" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder={parsed.domain ?? "example.com"}
            autoComplete="off" autoCapitalize="none" spellCheck={false} inputMode="url" aria-invalid={!!domainError} aria-describedby={domainError ? "domain-error" : undefined} />
          {domainError && <p className="field-error" id="domain-error">{domainError}</p>}

          <label htmlFor="records">Records from Resend</label>
          <textarea ref={textRef} id="records" value={text} onChange={(e) => setText(e.target.value)} rows={8} spellCheck={false} autoCapitalize="none" wrap="off"
            placeholder={"MX   send  feedback-smtp.us-east-1…\nTXT  send  v=spf1 include:amazonses…"}
            aria-invalid={!!textError || parsed.issues.length > 0} aria-describedby="records-help" />
          <div id="records-help" aria-live="polite">
            {textError && <p className="field-error">{textError}</p>}
            {parsed.issues.map((issue) => <p className="field-error" key={issue}>{issue}</p>)}
            {!text.trim() && !textError && <p className="hint">Copy the table from your domain’s page, or paste the API response. A zone file works too.</p>}
            {parsed.records.length > 0 && (
              <div className="read-as">
                <p>{parsed.records.length === 1 ? "1 record" : `${parsed.records.length} records`} to check:</p>
                <ul>
                  {parsed.records.map((r, i) => (
                    <li key={i}><b>{r.type}</b> <span>{clean ? toFqdn(r.name, clean) : r.name}</span></li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <div className="actions">
            <button type="submit" className="primary" aria-disabled={busy}>{busy ? "Checking records…" : "Check records"}</button>
            <button type="button" className="quiet" onClick={example} disabled={busy}>Try an example</button>
          </div>
          {error && <p className="field-error" role="alert">{error}</p>}
        </form>
        <p className="colophon">Independent tool, not made by Resend. It reads public DNS only, needs no account, and stores nothing you paste.</p>
      </header>

      <main className="listing-page" aria-busy={busy}>
        {report ? <Report report={report} headingRef={resultRef} busy={busy} onRecheck={() => void check(domain, text)} /> : <Blank busy={busy} />}
      </main>
    </div>
  );
}

function Blank({ busy }: { busy: boolean }) {
  return (
    <div className="blank">
      <h2>{busy ? "Asking the nameservers…" : "Three places are asked about every record"}</h2>
      <dl>
        <div><dt>Your nameserver</dt><dd>Holds the records you saved. If it is wrong here, the record needs a fix.</dd></div>
        <div><dt>Cloudflare</dt><dd>A public resolver. It may repeat an old answer until the TTL runs out.</dd></div>
        <div><dt>Google</dt><dd>A second public resolver, to see whether the change has reached everyone.</dd></div>
      </dl>
      <p>Right at your nameserver but not at the others means there is nothing to fix. You only have to wait, and you will see for how long.</p>
    </div>
  );
}
