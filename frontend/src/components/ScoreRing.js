import React from 'react';

/**
 * A ring showing `value` out of `max` with a label in the middle. Used for the final
 * score and for "steps done". Decorative parts are hidden; the label carries the meaning.
 */
export const ScoreRing = ({
  value, max = 100, label, caption, size = 140, stroke = 14, color = '#2563EB', track = '#E2E8F0', textColor = '#0B1B3F', captionColor = '#5B6478',
}) => {
  const r = (size - stroke) / 2;
  const circumference = 2 * Math.PI * r;
  const share = max > 0 && Number.isFinite(value) ? Math.min(1, Math.max(0, value / max)) : 0;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`${label}${caption ? ` ${caption}` : ''}`} className="shrink-0">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track} strokeWidth={stroke} />
      <circle
        cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round"
        strokeDasharray={`${share * circumference} ${circumference}`} transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
      <text x="50%" y={caption ? '48%' : '54%'} textAnchor="middle" fontSize={size / 5} fontWeight="800" fill={textColor}>{label}</text>
      {caption && <text x="50%" y="64%" textAnchor="middle" fontSize={Math.max(11, size / 12)} fill={captionColor}>{caption}</text>}
    </svg>
  );
};

/** One labelled bar per result component (percent of that component). */
export const ComponentBars = ({ components }) => (
  <ul className="m-0 p-0 list-none flex flex-col gap-2.5 flex-[1_1_220px]">
    {components.map((c) => (
      <li key={c.key} className="grid grid-cols-[8rem_minmax(0,1fr)_3rem] items-center gap-2.5">
        <span className="text-[13px] truncate" title={c.label}>{c.label}</span>
        <span className="h-2 rounded bg-slate-100" aria-hidden="true">
          <span className="block h-2 rounded bg-accent-600" style={{ width: `${c.percent ?? 0}%` }} />
        </span>
        <span className="text-[13px] font-bold text-right">{c.percent === null ? '–' : `${c.percent}%`}</span>
      </li>
    ))}
  </ul>
);
