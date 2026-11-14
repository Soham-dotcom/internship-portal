import React from 'react';
import {
  Area, AreaChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';

// Charts for the office dashboard ("SPIT Navy" design). One blue for the main series;
// branch colours differ in lightness as well as hue, so they stay apart for everyone.

const BRANCH_COLORS = ['#1D4ED8', '#60A5FA', '#BFDBFE', '#C2410C', '#FDBA74', '#64748B', '#0B1B3F', '#94A3B8', '#3B82F6', '#9A3412'];

export const ChartCard = ({ id, title, note, children }) => (
  <section aria-labelledby={id} className="section-card px-6 py-5 flex flex-col gap-4">
    <div className="flex items-baseline justify-between gap-3">
      <h2 id={id} className="section-title m-0">{title}</h2>
      {note && <span className="text-xs text-muted">{note}</span>}
    </div>
    {children}
  </section>
);

/** Share of students who have submitted each week's report. */
export const WeeklyReportsChart = ({ weeks, students }) => {
  const data = weeks.map(({ week, submitted }) => ({
    week: `W${week}`,
    percent: students ? Math.round((submitted / students) * 100) : 0,
    submitted,
  }));
  const summary = data.map((d) => `${d.week} ${d.percent}%`).join(', ');
  return (
    <ChartCard id="weekly-chart" title="Weekly report submission rate" note={`% of all ${students} students who submitted each week`}>
      <div role="img" aria-label={`Share of students who submitted each weekly report: ${summary}`} className="h-56">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
            <defs>
              <linearGradient id="weeklyFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#2563EB" stopOpacity={0.18} />
                <stop offset="100%" stopColor="#2563EB" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="#EEF2F7" vertical={false} />
            <XAxis dataKey="week" tick={{ fontSize: 12, fill: '#5B6478' }} axisLine={{ stroke: '#CBD5E1' }} tickLine={false} />
            <YAxis domain={[0, 100]} ticks={[0, 50, 100]} unit="%" tick={{ fontSize: 12, fill: '#5B6478' }} axisLine={false} tickLine={false} />
            <Tooltip formatter={(value, _name, item) => [`${value}% (${item.payload.submitted})`, 'Submitted']} />
            <Area type="monotone" dataKey="percent" stroke="#2563EB" strokeWidth={3} fill="url(#weeklyFill)" dot={{ r: 3, fill: '#2563EB' }} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </ChartCard>
  );
};

/** Donut of students per branch, with a legend that carries the numbers. */
export const BranchDonut = ({ branches }) => {
  const data = branches.filter((b) => b.count > 0).map((b) => ({ name: b.branch || 'Not set', value: b.count }));
  const total = data.reduce((sum, d) => sum + d.value, 0);
  return (
    <ChartCard id="branch-chart" title="Students by branch" note="all students this academic year">
      <div className="flex flex-wrap items-center gap-6">
        <div
          className="relative w-44 h-44 shrink-0"
          role="img"
          aria-label={`Students by branch: ${data.map((d) => `${d.name} ${d.value}`).join(', ')}`}
        >
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie data={data} dataKey="value" nameKey="name" innerRadius="62%" outerRadius="100%" paddingAngle={1} stroke="none">
                {data.map((d, i) => <Cell key={d.name} fill={BRANCH_COLORS[i % BRANCH_COLORS.length]} />)}
              </Pie>
              <Tooltip />
            </PieChart>
          </ResponsiveContainer>
          <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
            <span className="text-2xl font-extrabold text-navy">{total}</span>
            <span className="text-xs text-muted">students</span>
          </div>
        </div>
        <ul className="m-0 p-0 list-none grid grid-cols-2 gap-x-5 gap-y-2.5 flex-[1_1_200px]">
          {data.map((d, i) => (
            <li key={d.name} className="flex items-center gap-2 text-[13px]">
              <span className="w-2.5 h-2.5 rounded-[3px] shrink-0" style={{ background: BRANCH_COLORS[i % BRANCH_COLORS.length] }} aria-hidden="true" />
              <span className="truncate">{d.name}</span>
              <b className="ml-auto">{d.value}</b>
            </li>
          ))}
        </ul>
      </div>
    </ChartCard>
  );
};

/** Items ranked by count, as labelled bars (plain HTML: easy to read and to scan). */
export const RankedBars = ({ id, title, note, items, color = 'bg-accent-600' }) => {
  const top = items.filter((item) => item.label);
  const max = Math.max(1, ...top.map((item) => item.count));
  return (
    <ChartCard id={id} title={title} note={note}>
      {top.length === 0 ? (
        <p className="m-0 text-sm text-muted">Nothing to show yet.</p>
      ) : (
        <ul className="m-0 p-0 list-none flex flex-col gap-3">
          {top.map((item) => (
            <li key={item.label} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_2.5rem] items-center gap-3">
              <span className="text-[13px] truncate" title={item.label}>{item.label}</span>
              <span className="h-3 rounded-md bg-slate-100" aria-hidden="true">
                <span className={`block h-3 rounded-md ${color}`} style={{ width: `${(item.count / max) * 100}%` }} />
              </span>
              <b className="text-[13px] text-right">{item.count}</b>
            </li>
          ))}
        </ul>
      )}
    </ChartCard>
  );
};

/** Companies ranked by how many of this year's students intern there. */
export const TopCompanies = ({ companies, limit = 6 }) => (
  <RankedBars
    id="company-chart"
    title="Companies by number of interns"
    note={`students per company, top ${limit}`}
    items={companies.slice(0, limit).map((c) => ({ label: c.companyName || c._id, count: c.count }))}
  />
);
