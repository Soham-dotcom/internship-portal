import React, { useState } from 'react';
import { createInternship } from '../api/axios';
import { toast } from '../ui/feedback';

// "Add a student" form, opened from the Students page. Same fields and rules as before the redesign.

export const BRANCHES = ['COMPS', 'EXTC', 'CSE', 'MCA', 'AIML', 'IT', 'MECH', 'ETRX'];

const EMPTY = {
  name: '', email: '', uid: '', branch: '', phone: '', gender: '',
  companyName: '', companyLocation: '', externalMentorName: '', internshipType: 'Off-Campus', internshipTitle: '',
  startDate: '', endDate: '', duration: '', stipend: '', ctc: '', placementOffer: '', documentLink: '', remarks: '',
};

const Field = ({ label, required, children }) => (
  <label className="block">
    <span className="form-label">{label}{required && <span className="text-red-600"> *</span>}</span>
    {children}
  </label>
);

const Section = ({ title, children }) => (
  <fieldset className="flex flex-col gap-3">
    <legend className="text-xs font-bold text-muted uppercase tracking-[0.08em] mb-1">{title}</legend>
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">{children}</div>
  </fieldset>
);

const AddStudentModal = ({ onClose, onSaved }) => {
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const input = (name, props = {}) => (
    <input name={name} value={form[name]} className="form-input" onChange={(e) => setForm({ ...form, [name]: e.target.value })} {...props} />
  );
  const select = (name, options, placeholder) => (
    <select name={name} value={form[name]} className="form-select" onChange={(e) => setForm({ ...form, [name]: e.target.value })}>
      {placeholder && <option value="">{placeholder}</option>}
      {options.map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  );

  const save = async (e) => {
    e.preventDefault();
    if (!form.uid || !form.name) {
      setError('UID and name are required.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await createInternship(form);
      toast.success(`${form.name} added.`);
      onSaved();
    } catch (err) {
      setError(err.response?.data?.message || 'Could not add this student.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-navy/50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="add-student-title">
      <div className="bg-white rounded-card shadow-xl max-w-2xl w-full max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-line">
          <h2 id="add-student-title" className="section-title m-0">Add a student</h2>
          <button type="button" onClick={onClose} className="text-muted hover:text-ink p-1" aria-label="Close">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        <form onSubmit={save} className="px-6 py-5 overflow-y-auto flex flex-col gap-5">
          <Section title="Student">
            <Field label="Full name" required>{input('name', { required: true })}</Field>
            <Field label="UID" required>{input('uid', { required: true })}</Field>
            <Field label="College email">{input('email', { type: 'email' })}</Field>
            <Field label="Phone">{input('phone', { type: 'tel' })}</Field>
            <Field label="Branch">{select('branch', BRANCHES, 'Select a branch')}</Field>
            <Field label="Gender">{select('gender', ['Male', 'Female', 'Other'], 'Select')}</Field>
          </Section>
          <Section title="Internship">
            <Field label="Company">{input('companyName')}</Field>
            <Field label="Company location">{input('companyLocation')}</Field>
            <Field label="Internship type">{select('internshipType', ['Off-Campus', 'On-Campus', 'College-Arranged', 'Self-Arranged', '8th Sem'])}</Field>
            <Field label="Role / title">{input('internshipTitle')}</Field>
            <Field label="Company mentor">{input('externalMentorName')}</Field>
            <Field label="Duration (months)">{input('duration', { type: 'number', min: 0 })}</Field>
            <Field label="Start date">{input('startDate', { type: 'date' })}</Field>
            <Field label="End date">{input('endDate', { type: 'date' })}</Field>
          </Section>
          <Section title="Pay and placement">
            <Field label="Monthly stipend (INR)">{input('stipend', { placeholder: 'e.g. 25000' })}</Field>
            <Field label="CTC (LPA)">{input('ctc', { placeholder: 'e.g. 12.00' })}</Field>
            <Field label="Placement offer">{input('placementOffer')}</Field>
            <Field label="Offer letter link">{input('documentLink', { type: 'url', placeholder: 'https://' })}</Field>
          </Section>
          <Field label="Remarks">
            <textarea name="remarks" value={form.remarks} rows={3} className="form-input resize-none"
              onChange={(e) => setForm({ ...form, remarks: e.target.value })} />
          </Field>
          {error && <div className="alert-error" role="alert">{error}</div>}
          <div className="flex justify-end gap-2.5">
            <button type="button" onClick={onClose} className="btn-secondary">Cancel</button>
            <button type="submit" disabled={saving} className="btn-primary">{saving ? 'Saving…' : 'Add student'}</button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default AddStudentModal;
