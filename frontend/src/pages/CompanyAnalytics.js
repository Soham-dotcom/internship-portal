import React, { useState, useEffect, useCallback } from 'react';
import { axiosInstance } from '../api/axios';
import { EmptyState } from '../components/States';
import { toast } from '../ui/feedback';
import { BranchDonut, ChartCard, RankedBars } from '../components/dashboard/DashboardCharts';

const CompanyAnalytics = () => {
  const [companies, setCompanies]             = useState([]);
  const [totalCompanies, setTotalCompanies]   = useState(0);
  const [branches, setBranches]               = useState([]);
  const [mentors, setMentors]                 = useState([]);
  const [companyBranches, setCompanyBranches] = useState([]);
  const [techDistribution, setTechDistribution] = useState(null);
  const [techPositions, setTechPositions]     = useState([]);
  const [nonTechPositions, setNonTechPositions] = useState([]);
  const [searchQuery, setSearchQuery]         = useState('');
  const [searchResults, setSearchResults]     = useState([]);
  const [selectedCompany, setSelectedCompany] = useState(null);
  const [loading, setLoading]                 = useState(true);
  const [loadError, setLoadError]             = useState('');
  const [currentPage, setCurrentPage]         = useState(1);
  const itemsPerPage = 15;

  const fetchAnalytics = useCallback(async () => {
    try {
      setLoading(true);
      setLoadError('');
      const [companiesRes, branchesRes, mentorsRes, companyBranchesRes,
             techDistRes, techPosRes, nonTechPosRes] = await Promise.all([
        axiosInstance.get('/analytics/companies'),
        axiosInstance.get('/analytics/branches'),
        axiosInstance.get('/analytics/mentors'),
        axiosInstance.get('/analytics/companies/branches'),
        axiosInstance.get('/analytics/tech-distribution'),
        axiosInstance.get('/analytics/positions/tech'),
        axiosInstance.get('/analytics/positions/non-tech'),
      ]);
      if (companiesRes.data.success) {
        const list = companiesRes.data.data || [];
        setTotalCompanies(list.length);
        setCompanies(list.slice(0, 10));
      }
      if (branchesRes.data.success)       setBranches(branchesRes.data.data);
      if (mentorsRes.data.success)        setMentors(mentorsRes.data.data);
      if (companyBranchesRes.data.success) setCompanyBranches(companyBranchesRes.data.data);
      if (techDistRes.data.success) {
        const d = techDistRes.data.data;
        setTechDistribution([
          { category: 'Tech', count: d.tech },
          { category: 'Non-Tech', count: d.nonTech },
        ]);
      }
      if (techPosRes.data.success)    setTechPositions(techPosRes.data.data.slice(0, 10));
      if (nonTechPosRes.data.success) setNonTechPositions(nonTechPosRes.data.data.slice(0, 10));
    } catch (error) {
      // Never show an empty page for a failed load: it would look like there is no data.
      setLoadError(error.response?.data?.message || error.message || 'Could not load analytics.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchAnalytics(); }, [fetchAnalytics]);

  const handleSearch = async (query) => {
    setSearchQuery(query);
    if (query.length < 2) { setSearchResults([]); return; }
    try {
      const response = await axiosInstance.get('/analytics/companies/search', { params: { name: query } });
      if (response.data.success) setSearchResults(response.data.data);
    } catch (error) { toast.error(`Search failed: ${error.response?.data?.message || error.message}`); }
  };

  const handleSelectCompany = async (companyName) => {
    try {
      const response = await axiosInstance.get(`/analytics/companies/details/${encodeURIComponent(companyName)}`);
      if (response.data.success) {
        setSelectedCompany(response.data.data);
        setSearchQuery('');
        setSearchResults([]);
      }
    } catch (error) { toast.error(`Could not load company details: ${error.response?.data?.message || error.message}`); }
  };

  if (loading) {
    return (
      <div className="page-container">
        <p className="m-0 text-sm text-muted">Loading analytics…</p>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="page-container">
        <div className="alert-error flex items-center justify-between gap-3" role="alert">
          <span>Could not load analytics: {loadError}</span>
          <button type="button" className="btn-secondary" onClick={fetchAnalytics}>Try again</button>
        </div>
      </div>
    );
  }

  if (companies.length === 0) {
    return (
      <div className="page-container">
        <EmptyState
          title="No company data yet"
          message="Company analytics appear once student records with company names have been imported for this academic year."
          action={{ label: 'Import a sheet', to: '/upload' }}
        />
      </div>
    );
  }

  const topCompany = companies[0];
  const students = branches.reduce((sum, b) => sum + b.count, 0);
  const tech = techDistribution?.find((d) => d.category === 'Tech')?.count || 0;
  const nonTech = techDistribution?.find((d) => d.category === 'Non-Tech')?.count || 0;
  const classified = tech + nonTech;
  const techShare = classified ? Math.round((tech / classified) * 100) : 0;
  const paginatedCompanyBranches = companyBranches.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);
  const totalPages = Math.ceil(companyBranches.length / itemsPerPage);
  const ranked = (list) => list.map((item) => ({ label: item.companyName || item._id, count: item.count }));

  return (
    <div className="page-container">
      <header>
        <h1 className="page-title m-0">Analytics</h1>
        <p className="page-subtitle">Internships in the selected academic year, by company, branch and type of role. Each student is counted once.</p>
      </header>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Kpi label="Companies" value={totalCompanies} hint="with at least one intern" />
        <Kpi label="Students" value={students} hint="in this academic year" />
        <Kpi label="Company with the most interns" value={topCompany?.companyName || topCompany?._id || '–'} hint={`${topCompany?.count ?? 0} students`} small />
        <Kpi label="Students in technical roles" value={classified ? `${techShare}%` : '–'} hint={classified ? `of ${classified} students with a role type recorded` : 'No role types recorded yet'} />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        <RankedBars id="companies-chart" title="Companies by number of interns" note="students per company, top 10" items={ranked(companies)} />
        <BranchDonut branches={branches.map((b) => ({ branch: b._id, count: b.count }))} />
      </div>

      {classified > 0 && (
        <ChartCard id="tech-split" title="Technical vs non-technical roles" note={`${classified} of ${students} students have a role type recorded`}>
          <div className="flex h-4 rounded-full overflow-hidden bg-slate-100" role="img"
            aria-label={`Technical ${tech}, non-technical ${nonTech}`}
          >
            <span className="bg-accent-600" style={{ width: `${techShare}%` }} />
            <span className="bg-attention-600" style={{ width: `${100 - techShare}%` }} />
          </div>
          <div className="flex flex-wrap gap-6 text-[13px]">
            <span className="flex items-center gap-2"><span className="w-2.5 h-2.5 rounded-[3px] bg-accent-600" aria-hidden="true" />Technical <b>{tech}</b> ({techShare}%)</span>
            <span className="flex items-center gap-2"><span className="w-2.5 h-2.5 rounded-[3px] bg-attention-600" aria-hidden="true" />Non-technical <b>{nonTech}</b> ({100 - techShare}%)</span>
            {students > classified && (
              <span className="text-muted">Not counted: <b className="text-ink">{students - classified}</b> {students - classified === 1 ? 'student' : 'students'} with no role type or no company in the placement sheet</span>
            )}
          </div>
        </ChartCard>
      )}

      {(techPositions.length > 0 || nonTechPositions.length > 0) && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
          {techPositions.length > 0 && <RankedBars id="tech-roles" title="Most common technical roles" note="students per job title, top 10" items={ranked(techPositions)} />}
          {nonTechPositions.length > 0 && <RankedBars id="nontech-roles" title="Most common non-technical roles" note="students per job title, top 10" items={ranked(nonTechPositions)} color="bg-attention-600" />}
        </div>
      )}

      {mentors.length > 0 && (
        <RankedBars id="mentor-chart" title="Industry evaluators by students assigned" note="students in their evaluation groups, top 10" items={ranked(mentors.slice(0, 10))} color="bg-navy" />
      )}

      <section aria-labelledby="lookup-title" className="section-card px-6 py-5 flex flex-col gap-4">
        <div>
          <h2 id="lookup-title" className="section-title m-0">Look up a company</h2>
          <p className="m-0 mt-1 text-[13px] text-muted">Search for a company to see its interns, their roles and branches.</p>
        </div>
        <div className="relative max-w-md">
          <label className="sr-only" htmlFor="company-search">Company name</label>
          <input id="company-search" type="search" placeholder="Type a company name (at least 2 letters)" value={searchQuery}
            onChange={(e) => handleSearch(e.target.value)} className="form-input" autoComplete="off" />
          {searchResults.length > 0 && (
            <ul className="absolute z-10 w-full m-0 p-1.5 list-none bg-white border border-line rounded-xl shadow-lg mt-1 max-h-60 overflow-y-auto">
              {searchResults.map((company) => (
                <li key={company._id}>
                  <button type="button" onClick={() => handleSelectCompany(company._id)}
                    className="w-full text-left px-3 py-2 rounded-lg hover:bg-page"
                  >
                    <div className="text-sm font-semibold">{company.companyName || company._id}</div>
                    <div className="text-xs text-muted">{[company.location, `${company.count} student${company.count === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}</div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {selectedCompany && (
          <div className="border border-line rounded-xl overflow-hidden">
            <div className="flex items-center justify-between gap-3 px-5 py-3 bg-page border-b border-line">
              <div>
                <h3 className="m-0 text-base font-bold">{selectedCompany.details.companyName}</h3>
                {selectedCompany.details.companyLocation && <p className="m-0 text-xs text-muted">{selectedCompany.details.companyLocation}</p>}
              </div>
              <button type="button" onClick={() => setSelectedCompany(null)} className="btn-secondary h-9">Close</button>
            </div>
            <div className="grid grid-cols-3 border-b border-line">
              {[
                ['Interns', selectedCompany.details.totalStudents],
                ['Distinct role titles', selectedCompany.roles?.length ?? 0],
                ['Branches', new Set(selectedCompany.students.map((s) => s.branch).filter(Boolean)).size],
              ].map(([label, value]) => (
                <div key={label} className="px-5 py-3 border-r border-line last:border-r-0">
                  <p className="m-0 text-xs font-semibold text-muted">{label}</p>
                  <p className="m-0 text-xl font-extrabold text-navy">{value}</p>
                </div>
              ))}
            </div>
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead><tr><th>Student</th><th>Branch</th><th>Role title</th></tr></thead>
                <tbody>
                  {selectedCompany.students.map((student) => (
                    <tr key={student.uid}>
                      <td>
                        <div className="flex flex-col">
                          <span className="font-semibold">{student.name}</span>
                          <span className="text-xs text-muted tabular-nums">{student.uid}</span>
                        </div>
                      </td>
                      <td>{student.branch || '–'}</td>
                      <td>{student.internshipTitle || '–'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {companyBranches.length > 0 && (
        <section aria-labelledby="matrix-title" className="section-card overflow-hidden">
          <div className="px-6 py-4 border-b border-line flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="matrix-title" className="section-title m-0">Interns per branch at each company</h2>
            <span className="text-xs text-muted">{companyBranches.length} companies, most interns first</span>
          </div>
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead><tr><th>Company</th><th>Interns by branch</th><th className="text-right">Total interns</th></tr></thead>
              <tbody>
                {paginatedCompanyBranches.map((company) => (
                  <tr key={company._id}>
                    <td className="font-semibold">{company.companyName || company._id}</td>
                    <td>
                      <div className="flex flex-wrap gap-1.5">
                        {company.branches.map((b) => (
                          <span key={b.branch} className="text-[11px] font-bold text-slate-600 bg-slate-100 rounded px-1.5 py-0.5">{b.branch} {b.count}</span>
                        ))}
                      </div>
                    </td>
                    <td className="text-right font-semibold tabular-nums">{company.total}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {totalPages > 1 && (
            <nav className="flex items-center justify-between gap-3 px-6 py-3 border-t border-line" aria-label="Pages">
              <span className="text-[13px] text-muted">Page {currentPage} of {totalPages}</span>
              <div className="flex gap-2">
                <button type="button" onClick={() => setCurrentPage((p) => Math.max(1, p - 1))} disabled={currentPage === 1} className="btn-secondary h-9">Previous</button>
                <button type="button" onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))} disabled={currentPage === totalPages} className="btn-secondary h-9">Next</button>
              </div>
            </nav>
          )}
        </section>
      )}
    </div>
  );
};

const Kpi = ({ label, value, hint, small }) => (
  <div className="stat-card">
    <p className="stat-label">{label}</p>
    <p className={`m-0 font-extrabold text-navy ${small ? 'text-lg leading-tight mt-1 truncate' : 'stat-value'}`} title={String(value)}>{value}</p>
    {hint && <p className="m-0 text-xs text-muted">{hint}</p>}
  </div>
);

export default CompanyAnalytics;
