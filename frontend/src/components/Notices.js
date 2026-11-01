import React from 'react';
import { localDay } from '../utils/dates';

/** Office notices for the signed-in student or evaluator. Plain text, never HTML. */
const Notices = ({ notices }) => (
  <div className="section-card">
    <div className="section-card-header"><h2 className="section-title">Notices from the office</h2></div>
    <ul className="section-card-body space-y-3">
      {notices.map((notice) => (
        <li key={notice._id}>
          <p className="text-sm font-semibold text-gray-800">{notice.title}</p>
          <p className="text-sm text-gray-700 whitespace-pre-line">{notice.body}</p>
          <p className="text-xs text-gray-400">{localDay(notice.createdAt)}</p>
        </li>
      ))}
    </ul>
  </div>
);

export default Notices;
