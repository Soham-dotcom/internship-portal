import React from 'react';
import { BrowserRouter as Router, Routes, Route } from 'react-router-dom';
import ProtectedLayout from './components/ProtectedLayout';
import RoleRoute from './components/RoleRoute';
import { OFFICE_ROLES, EVALUATOR_ROLES } from './auth/session';
import Login from './pages/Login';
import ForgotPassword from './pages/ForgotPassword';
import ResetPassword from './pages/ResetPassword';
import Dashboard from './pages/Dashboard';
import InternshipList from './pages/InternshipList';
import ExcelUpload from './pages/ExcelUpload';
import EvaluationMatrixUpload from './pages/EvaluationMatrixUpload';
import WeeklyReportViewer from './pages/WeeklyReportViewer';
import EvaluationOverview from './pages/EvaluationOverview';
import GroupGenerator from './pages/GroupGenerator';
import StudentPicker from './pages/StudentPicker';
import CompanyAnalytics from './pages/CompanyAnalytics';
import MentorEdit from './pages/MentorEdit';
import AllGroups from './pages/AllGroups';
import AllMentors from './pages/AllMentors';
import RecycleBin from './pages/RecycleBin';
import Locks from './pages/Locks';
import AuditLog from './pages/AuditLog';
import Account from './pages/Account';
import Users from './pages/Users';
import CycleDashboard from './pages/office/CycleDashboard';
import Reminders from './pages/office/Reminders';
import NoticesAdmin from './pages/office/NoticesAdmin';
import ChangeRequests from './pages/office/ChangeRequests';
import DocumentReview from './pages/office/DocumentReview';
import ResultSheet from './pages/office/ResultSheet';
import Deadlines from './pages/office/Deadlines';
import StudentHome from './pages/me/StudentHome';
import StudentWeeklyReports from './pages/me/StudentWeeklyReports';
import StudentDocuments from './pages/me/StudentDocuments';
import StudentResults from './pages/me/StudentResults';
import EvaluatorGroups from './pages/me/EvaluatorGroups';

function App() {
  return (
    <Router>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route element={<ProtectedLayout />}>
          <Route path="/account" element={<Account />} />

          <Route element={<RoleRoute allow={OFFICE_ROLES} />}>
            <Route path="/" element={<Dashboard />} />
            <Route path="/internships" element={<InternshipList />} />
            <Route path="/upload" element={<ExcelUpload />} />
            <Route path="/evaluation-upload" element={<EvaluationMatrixUpload />} />
            <Route path="/evaluation-overview" element={<EvaluationOverview />} />
            <Route path="/weekly-reports" element={<WeeklyReportViewer />} />
            <Route path="/groups" element={<GroupGenerator />} />
            <Route path="/all-groups" element={<AllGroups />} />
            <Route path="/all-mentors" element={<AllMentors />} />
            <Route path="/picker" element={<StudentPicker />} />
            <Route path="/analytics" element={<CompanyAnalytics />} />
            <Route path="/mentor-edit" element={<MentorEdit />} />
            <Route path="/recycle-bin" element={<RecycleBin />} />
            <Route path="/locks" element={<Locks />} />
            <Route path="/audit-log" element={<AuditLog />} />
            <Route path="/users" element={<Users />} />
            <Route path="/cycle" element={<CycleDashboard />} />
            <Route path="/reminders" element={<Reminders />} />
            <Route path="/notices" element={<NoticesAdmin />} />
            <Route path="/change-requests" element={<ChangeRequests />} />
            <Route path="/document-review" element={<DocumentReview />} />
            <Route path="/result-sheet" element={<ResultSheet />} />
            <Route path="/deadlines" element={<Deadlines />} />
          </Route>

          <Route element={<RoleRoute allow={['student']} />}>
            <Route path="/me" element={<StudentHome />} />
            <Route path="/me/weekly-reports" element={<StudentWeeklyReports />} />
            <Route path="/me/documents" element={<StudentDocuments />} />
            <Route path="/me/results" element={<StudentResults />} />
          </Route>

          <Route element={<RoleRoute allow={EVALUATOR_ROLES} />}>
            <Route path="/me/groups" element={<EvaluatorGroups />} />
          </Route>
        </Route>
      </Routes>
    </Router>
  );
}

export default App;
