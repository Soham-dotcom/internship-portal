import React from 'react';

// Shared layout for the office's review queues (corrections, documents): a header with the
// count, one card per item, and a calm empty state. "SPIT Navy" design, approved 2026-11-02.

export const ReviewQueue = ({ title, subtitle, count, empty, children }) => (
  <div className="page-container max-w-5xl">
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="page-title m-0">{title}</h1>
        <p className="page-subtitle">{subtitle}</p>
      </div>
      {count !== null && count !== undefined && (
        <span className={count ? 'badge-orange' : 'badge-green'}>{count ? `${count} waiting` : 'All done'}</span>
      )}
    </header>
    {count === 0 ? (
      <div className="section-card px-6 py-12 flex flex-col items-center gap-2 text-center">
        <span className="w-12 h-12 rounded-full bg-green-50 text-green-700 flex items-center justify-center text-xl" aria-hidden="true">✓</span>
        <p className="m-0 text-[15px] font-bold">Nothing waiting</p>
        <p className="m-0 text-sm text-muted">{empty}</p>
      </div>
    ) : children}
  </div>
);

const initials = (name) => String(name || '?').split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();

export const ReviewCard = ({ name, uid, meta, children, actions }) => (
  <article className="section-card px-5 py-4 flex flex-wrap items-start gap-4">
    <span className="w-10 h-10 rounded-full bg-accent-100 text-blue-800 text-[13px] font-bold flex items-center justify-center shrink-0" aria-hidden="true">
      {initials(name)}
    </span>
    <div className="flex-[1_1_320px] min-w-0 flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-[15px] font-bold">{name}</span>
        <span className="text-xs text-muted tabular-nums">{uid}{meta ? ` · ${meta}` : ''}</span>
      </div>
      {children}
    </div>
    <div className="flex gap-2.5 shrink-0 self-center">{actions}</div>
  </article>
);
