// The printable "paper" layout shared by every formal application (role
// requests, club applications, OD claims). It always shows the record as
// stored in the database; "Print / Save as PDF" uses the browser's print
// dialog, and the print stylesheet (index.css) prints only this document.
import type { ReactNode } from 'react';
import { Printer } from 'lucide-react';
import { BrandBanner } from './brand/Brand';
import { Button } from './ui';

export function FormalDocument({ title, subtitle, office = 'Office of Student Affairs · CampusSync Administration', refs, children, footer }: {
  title: string; subtitle?: string; office?: string;
  refs: Array<[label: string, value: ReactNode]>;
  children: ReactNode; footer?: string;
}) {
  return (
    <article className="formal-doc" aria-label={title}>
      <header className="flex flex-wrap items-start justify-between gap-4 border-b-[3px] border-double border-[#4a2e35] pb-3">
        <BrandBanner className="!w-auto h-12" />
        <p className="doc-muted text-right text-[11px] leading-snug">{office.split(' · ').map(l => <span key={l} className="block">{l}</span>)}</p>
      </header>
      <h2 className="mt-4 text-center font-display text-[17px] font-extrabold tracking-[0.06em] uppercase">{title}</h2>
      {subtitle && <p className="doc-muted mb-3 text-center text-xs">{subtitle}</p>}
      <dl className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] border border-[#91717a]">
        {refs.map(([k, v]) => (
          <div key={k} className="min-w-0 border-r border-[#eae3d9] px-2 py-1.5 [overflow-wrap:anywhere]">
            <dt className="text-[10px] font-bold tracking-[0.08em] text-[#91717a] uppercase">{k}</dt>
            <dd className="font-semibold">{v}</dd>
          </div>
        ))}
      </dl>
      {children}
      <footer className="doc-muted mt-5 flex flex-wrap justify-between gap-2 text-[10px]">
        <span>{footer}</span><span>Generated from the CampusSync record</span>
      </footer>
    </article>
  );
}

export function DocSection({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className="mt-5">
      <h3 className="doc-rule mb-1.5 border-b pb-1 font-display text-xs font-extrabold tracking-[0.08em] text-[#4a2e35] uppercase">{n} · {title}</h3>
      {children}
    </section>
  );
}

export function DocFields({ rows }: { rows: Array<[string, ReactNode]> }) {
  return (
    <dl className="grid grid-cols-[minmax(110px,40%)_1fr] gap-x-3">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="doc-muted py-0.5">{k}</dt>
          <dd className="py-0.5 font-semibold [overflow-wrap:anywhere]">{v ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

export function DocText({ children }: { children: ReactNode }) {
  return <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{children}</p>;
}

export function DocDeclaration({ text, by, at }: { text: string; by: ReactNode; at: ReactNode }) {
  return (
    <>
      <p className="border-l-[3px] border-[#d96b43] bg-[#f7f3ec] px-2.5 py-2 italic">{text}</p>
      <p className="mt-1.5">Declared electronically by <b>{by}</b> on {at}.</p>
    </>
  );
}

/** "For office use" box: filled from the record once decided, ruled lines while pending. */
export function DocOfficeUse({ title = 'For office use: administration', fields, remarks }: {
  title?: string; fields: Array<[string, ReactNode | null]>; remarks?: ReactNode | null;
}) {
  return (
    <div className="mt-5 border-[1.5px] border-[#4a2e35] px-3 py-2.5">
      <p className="mb-2 font-display text-[11px] font-extrabold tracking-[0.1em] uppercase">{title}</p>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-x-5 gap-y-3">
        {fields.map(([k, v]) => (
          <p key={k} className="doc-muted flex min-h-7 items-end gap-1.5 border-b border-[#91717a] pb-0.5 text-[11px]">{k}:{v != null && <b className="text-[#2b1a1f]">{v}</b>}</p>
        ))}
      </div>
      <p className="doc-muted mt-3 flex min-h-7 items-end gap-1.5 border-b border-[#91717a] pb-0.5 text-[11px]">Remarks:{remarks != null && <b className="text-[#2b1a1f]">{remarks}</b>}</p>
    </div>
  );
}

export function PrintButton() {
  return <Button variant="secondary" size="sm" className="no-print" onClick={() => window.print()}><Printer className="size-4" />Print / Save as PDF</Button>;
}
