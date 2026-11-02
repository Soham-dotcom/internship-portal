import React from 'react';
import { localDay } from '../utils/dates';

/** Office notices for the signed-in student or evaluator. Plain text, never HTML. */
const Notices = ({ notices }) => (
  <section aria-labelledby="notices-title" className="section-card px-6 py-5 flex flex-col gap-3">
    <h2 id="notices-title" className="section-title m-0">Notices from the office</h2>
    <ul className="m-0 p-0 list-none flex flex-col gap-3">
      {notices.map((notice, i) => (
        <li key={notice._id} className={`flex flex-col gap-1 p-3.5 rounded-[10px] ${i === 0 ? 'bg-accent-50' : 'bg-slate-50'}`}>
          <div className="flex justify-between gap-3">
            <span className="text-sm font-bold">{notice.title}</span>
            <span className="text-xs text-muted whitespace-nowrap">{localDay(notice.createdAt)}</span>
          </div>
          <p className="m-0 text-sm text-slate-700 whitespace-pre-line">{notice.body}</p>
        </li>
      ))}
    </ul>
  </section>
);

export default Notices;
