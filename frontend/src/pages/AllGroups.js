import React, { useState, useEffect, useCallback } from 'react';
import axios from 'axios';
import { 
  listGroupsWithMentors, 
  exportGroups, 
  exportSingleGroup,
  unassignStudents,
  allocateExternalMentorsToAll,
  allocateInternalMentorsToAll,
  allocateExternalMentorToGroup,
  allocateInternalMentorToGroup,
  searchGroups,
  syncMentors,
  updateGroup,
  assignMentorToGroup,
  sendGroupMail
} from '../api/groups';
import { axiosInstance } from '../api/axios';
import { confirmDialog } from '../ui/feedback';
import { getMailDraft, saveMailDraft, listSenderEmails, addSenderEmail } from '../api/mail';
import { isAdmin } from '../auth/session';

const AllGroups = () => {
  const [groups, setGroups] = useState([]);
  const [filteredGroups, setFilteredGroups] = useState([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState({ type: '', text: '' });
  const [expandedGroups, setExpandedGroups] = useState(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);

  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState(null);
  const [editFormData, setEditFormData] = useState({
    name: '',
    students: [],
    externalMentor: '',
    internalMentor: ''
  });
  const [availableExternalMentors, setAvailableExternalMentors] = useState([]);
  const [availableInternalMentors, setAvailableInternalMentors] = useState([]);
  const [saving, setSaving] = useState(false);

  const [sendingMailByGroupId, setSendingMailByGroupId] = useState({});

  const [draftModalOpen, setDraftModalOpen] = useState(false);
  const [draftLoading, setDraftLoading] = useState(false);
  const [draftSaving, setDraftSaving] = useState(false);
  const [draftForm, setDraftForm] = useState({ subject: '', body: '', evaluationLink: '' });
  const [draftModalError, setDraftModalError] = useState('');

  const [sendMailModalOpen, setSendMailModalOpen] = useState(false);
  const [sendMailModalError, setSendMailModalError] = useState('');
  const [mailGroup, setMailGroup] = useState(null);
  const [mailRecipientType, setMailRecipientType] = useState('external');
  const [mailEvaluationLink, setMailEvaluationLink] = useState('');
  const [senderEmails, setSenderEmails] = useState([]);
  const [selectedSenderEmailId, setSelectedSenderEmailId] = useState('');
  const [loadingSenderEmails, setLoadingSenderEmails] = useState(false);
  const [addingSender, setAddingSender] = useState(false);
  const [newSenderForm, setNewSenderForm] = useState({ email: '', password: '' });
  const [addingSenderSaving, setAddingSenderSaving] = useState(false);

  const [assignMentorModalOpen, setAssignMentorModalOpen] = useState(false);
  const [assigningGroup, setAssigningGroup] = useState(null);
  const [assignMentorType, setAssignMentorType] = useState('external');
  const [selectedMentorId, setSelectedMentorId] = useState('');
  const [assigningMentorByGroupId, setAssigningMentorByGroupId] = useState({});
  const [view, setView] = useState('all');

  // Reloads quietly: an action's own message ("Assigned …") stays on screen, and the
  // page is not swapped for a spinner after the first load.
  const fetchGroups = useCallback(async () => {
    try {
      const response = await listGroupsWithMentors();
      if (response.data.success) {
        setGroups(response.data.data);
        setFilteredGroups(response.data.data);
      }
    } catch (error) {
      setMessage({ type: 'error', text: error.response?.data?.message || 'Error loading groups' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchGroups(); }, [fetchGroups]);

  useEffect(() => {
    if (searchQuery.trim() === '') {
      setFilteredGroups(groups);
      return;
    }
    setSearching(true);
    // A response for an older query must never overwrite a newer one (or the full
    // list after the box is cleared), so the in-flight request is cancelled whenever
    // the query changes.
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await searchGroups(searchQuery, { signal: controller.signal });
        if (response.data.success) {
          setFilteredGroups(response.data.data);
          setMessage({ type: 'info', text: `Found ${response.data.count} groups matching "${searchQuery}"` });
        }
      } catch (error) {
        if (axios.isCancel(error)) return; // superseded by a newer search
        setMessage({ type: 'error', text: 'Error searching groups' });
      } finally {
        if (!controller.signal.aborted) setSearching(false);
      }
    }, 500);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [searchQuery, groups]);

  const toggleGroup = (groupId) => {
    const newExpanded = new Set(expandedGroups);
    if (newExpanded.has(groupId)) { newExpanded.delete(groupId); } else { newExpanded.add(groupId); }
    setExpandedGroups(newExpanded);
  };

  const handleExportAll = async () => {
    try {
      if (!groups || groups.length === 0) { setMessage({ type: 'error', text: 'No groups to export' }); return; }
      const formattedGroups = groups.map(group => ({
        _id: group._id, groupId: group._id, groupName: group.groupName,
        groupNumber: parseInt(group.groupName.replace('Group ', '')) || 0, students: group.students
      }));
      const response = await exportGroups(formattedGroups);
      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `all_student_groups_${new Date().toISOString().split('T')[0]}.xlsx`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
      setMessage({ type: 'success', text: 'All groups exported successfully!' });
    } catch (error) {
      setMessage({ type: 'error', text: error.response?.data?.message || 'Error exporting groups' });
    }
  };

  const handleExportSingleGroup = async (group) => {
    try {
      const response = await exportSingleGroup(group);
      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `${group.groupName.replace(/\s+/g, '_')}_${new Date().toISOString().split('T')[0]}.xlsx`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
      setMessage({ type: 'success', text: `${group.groupName} exported successfully!` });
    } catch (error) {
      setMessage({ type: 'error', text: error.response?.data?.message || 'Error exporting group' });
    }
  };

  const handleUnassignGroup = async (group) => {
    if (!await confirmDialog({
      title: `Unassign ${group.groupName}?`,
      message: `All ${group.studentCount} students go back to the unassigned pool and the empty group is removed. Their marks are not affected.`,
      confirmLabel: 'Unassign',
      danger: true,
    })) return;
    try {
      const uids = group.students.map(s => s.uid);
      const response = await unassignStudents(uids);
      if (response.data.success) { setMessage({ type: 'success', text: response.data.message }); fetchGroups(); }
    } catch (error) {
      setMessage({ type: 'error', text: error.response?.data?.message || 'Error unassigning students' });
    }
  };

  const handleUnassignAllGroups = async () => {
    const totalStudents = groups.reduce((sum, g) => sum + g.studentCount, 0);
    if (!await confirmDialog({
      title: 'Unassign every group?',
      message: `All ${totalStudents} students in all ${groups.length} groups go back to the unassigned pool, and the groups are removed. Marks are not affected.`,
      confirmLabel: 'Unassign all',
      danger: true,
    })) return;
    try {
      const allUids = [];
      groups.forEach(group => { group.students.forEach(student => { allUids.push(student.uid); }); });
      const response = await unassignStudents(allUids);
      if (response.data.success) {
        setMessage({ type: 'success', text: `Successfully unassigned all ${totalStudents} students from ${groups.length} groups` });
        fetchGroups();
      }
    } catch (error) {
      setMessage({ type: 'error', text: error.response?.data?.message || 'Error unassigning all groups' });
    }
  };

  const handleAllocateExternalMentorsToAll = async () => {
    const unassignedGroups = groups.filter(g => !g.externalMentor);
    if (unassignedGroups.length === 0) { setMessage({ type: 'warning', text: 'All groups already have external evaluators assigned.' }); return; }
    if (!await confirmDialog({ message: `Allocate external evaluators to ${unassignedGroups.length} groups?` })) return;
    try {
      const response = await allocateExternalMentorsToAll();
      if (response.data.success) { setMessage({ type: 'success', text: response.data.message }); fetchGroups(); }
    } catch (error) {
      setMessage({ type: 'error', text: error.response?.data?.message || 'Error allocating external evaluators' });
    }
  };

  const handleAllocateInternalMentorsToAll = async () => {
    const unassignedGroups = groups.filter(g => !g.internalMentor);
    if (unassignedGroups.length === 0) { setMessage({ type: 'warning', text: 'All groups already have internal examiners assigned.' }); return; }
    if (!await confirmDialog({ message: `Allocate internal examiners to ${unassignedGroups.length} groups?` })) return;
    try {
      const response = await allocateInternalMentorsToAll();
      if (response.data.success) { setMessage({ type: 'success', text: response.data.message }); fetchGroups(); }
    } catch (error) {
      setMessage({ type: 'error', text: error.response?.data?.message || 'Error allocating internal examiners' });
    }
  };

  const handleAllocateExternalMentorToGroup = async (groupId, groupName) => {
    if (!await confirmDialog({ message: `Allocate a random external evaluator to ${groupName}?` })) return;
    try {
      const response = await allocateExternalMentorToGroup(groupId);
      if (response.data.success) { setMessage({ type: 'success', text: response.data.message }); fetchGroups(); }
    } catch (error) {
      setMessage({ type: 'error', text: error.response?.data?.message || 'Error allocating external evaluator' });
    }
  };

  const handleAllocateInternalMentorToGroup = async (groupId, groupName) => {
    if (!await confirmDialog({ message: `Allocate a random internal examiner to ${groupName}?` })) return;
    try {
      const response = await allocateInternalMentorToGroup(groupId);
      if (response.data.success) { setMessage({ type: 'success', text: response.data.message }); fetchGroups(); }
    } catch (error) {
      setMessage({ type: 'error', text: error.response?.data?.message || 'Error allocating internal examiner' });
    }
  };

  const handleSyncMentors = async () => {
    if (!await confirmDialog({ message: 'Sync Evaluator Assignments? This will fix any evaluators incorrectly marked as assigned/unassigned.' })) return;
    try {
      setLoading(true);
      const response = await syncMentors();
      if (response.data.success) { setMessage({ type: 'success', text: response.data.message }); fetchGroups(); }
    } catch (error) {
      setMessage({ type: 'error', text: error.response?.data?.message || 'Error syncing evaluators' });
    } finally {
      setLoading(false);
    }
  };

  const handleOpenEditModal = async (group) => {
    setEditingGroup(group);
    setEditFormData({
      name: group.groupName,
      students: group.students.map(s => s.uid).join(', '),
      externalMentor: group.externalMentor?._id || '',
      internalMentor: group.internalMentor?._id || ''
    });
    try {
      const [externalRes, internalRes] = await Promise.all([
        axiosInstance.get('/upload/mentors'),
        axiosInstance.get('/upload/internal-mentors')
      ]);
      if (externalRes.data.success) setAvailableExternalMentors(externalRes.data.data);
      if (internalRes.data.success) setAvailableInternalMentors(internalRes.data.data);
    } catch (error) {
      console.error('Error fetching mentors:', error);
    }
    setEditModalOpen(true);
  };

  const handleOpenAssignMentorModal = async (group, type = 'external') => {
    if (!group?._id) return;

    setAssigningGroup(group);
    setAssignMentorType(type);

    const currentId = type === 'external' ? group.externalMentor?._id : group.internalMentor?._id;
    setSelectedMentorId(currentId || '');

    try {
      if (type === 'external' && availableExternalMentors.length === 0) {
        const res = await axiosInstance.get('/upload/mentors');
        if (res.data.success) setAvailableExternalMentors(res.data.data);
      }
      if (type === 'internal' && availableInternalMentors.length === 0) {
        const res = await axiosInstance.get('/upload/internal-mentors');
        if (res.data.success) setAvailableInternalMentors(res.data.data);
      }
    } catch (error) {
      setMessage({ type: 'error', text: 'Error loading mentors' });
    }

    setAssignMentorModalOpen(true);
  };

  const handleAssignMentorTypeChange = async (nextType) => {
    if (!assigningGroup) return;

    setAssignMentorType(nextType);
    const currentId = nextType === 'external' ? assigningGroup.externalMentor?._id : assigningGroup.internalMentor?._id;
    setSelectedMentorId(currentId || '');

    try {
      if (nextType === 'external' && availableExternalMentors.length === 0) {
        const res = await axiosInstance.get('/upload/mentors');
        if (res.data.success) setAvailableExternalMentors(res.data.data);
      }
      if (nextType === 'internal' && availableInternalMentors.length === 0) {
        const res = await axiosInstance.get('/upload/internal-mentors');
        if (res.data.success) setAvailableInternalMentors(res.data.data);
      }
    } catch (error) {
      setMessage({ type: 'error', text: 'Error loading mentors' });
    }
  };

  const handleCloseAssignMentorModal = () => {
    setAssignMentorModalOpen(false);
    setAssigningGroup(null);
    setAssignMentorType('external');
    setSelectedMentorId('');
  };

  const handleConfirmAssignMentor = async () => {
    const groupId = assigningGroup?._id;
    if (!groupId) return;

    if (!selectedMentorId) {
      setMessage({ type: 'error', text: 'Please select an evaluator' });
      return;
    }

    if (assigningMentorByGroupId[groupId]) return;

    const ok = await confirmDialog({ message: 'Are you sure you want to assign/change evaluator?' });
    if (!ok) return;

    setAssigningMentorByGroupId(prev => ({ ...prev, [groupId]: true }));
    setMessage({ type: '', text: '' });

    try {
      const response = await assignMentorToGroup(groupId, {
        mentorId: selectedMentorId,
        mentorType: assignMentorType
      });

      if (response.data.success) {
        const updated = response.data.data;

        // Update UI instantly without full refresh
        setGroups(prev => prev.map(g => (g._id === updated._id ? updated : g)));
        setFilteredGroups(prev => prev.map(g => (g._id === updated._id ? updated : g)));

        setMessage({ type: 'success', text: response.data.message || 'Evaluator assigned successfully' });
        handleCloseAssignMentorModal();
      } else {
        setMessage({ type: 'error', text: response.data.message || 'Error assigning evaluator' });
      }
    } catch (error) {
      setMessage({ type: 'error', text: error.response?.data?.message || 'Error assigning evaluator' });
    } finally {
      setAssigningMentorByGroupId(prev => ({ ...prev, [groupId]: false }));
    }
  };

  const handleCloseEditModal = () => {
    setEditModalOpen(false);
    setEditingGroup(null);
    setEditFormData({ name: '', students: [], externalMentor: '', internalMentor: '' });
  };

  const handleSaveGroupEdit = async () => {
    if (!editingGroup) return;
    if (!editFormData.name.trim()) { setMessage({ type: 'error', text: 'Group name is required' }); return; }
    setSaving(true);
    try {
      const updateData = {
        name: editFormData.name,
        externalMentor: editFormData.externalMentor || null,
        internalMentor: editFormData.internalMentor || null
      };
      const response = await updateGroup(editingGroup._id, updateData);
      if (response.data.success) {
        setMessage({ type: 'success', text: `${editFormData.name} updated successfully` });
        handleCloseEditModal();
        fetchGroups();
      }
    } catch (error) {
      setMessage({ type: 'error', text: error.response?.data?.message || 'Error updating group' });
    } finally {
      setSaving(false);
    }
  };

  const handleSendMailToGroupMentor = async (group) => {
    console.log('[UI] Click: Send Mail', { groupId: group?._id, groupName: group?.groupName });
    const groupId = group?._id;
    if (!groupId) return;
    if (sendingMailByGroupId[groupId]) return;

    // Pick a sensible default recipient type
    const defaultType = group.externalMentor?.email ? 'external' : group.internalMentor?.email ? 'internal' : 'external';
    setMailRecipientType(defaultType);
    setMailGroup(group);
    setSelectedSenderEmailId('');
    setAddingSender(false);
    setNewSenderForm({ email: '', password: '' });

    setSendMailModalError('');

    setSendMailModalOpen(true);

    // Load sender emails list
    setLoadingSenderEmails(true);
    try {
      console.log('[API] listSenderEmails()');
      const res = await listSenderEmails();
      if (res.data.success) {
        setSenderEmails(res.data.data || []);
      }
    } catch (error) {
      const msg = error.response?.data?.message || 'Error loading sender emails';
      setSendMailModalError(msg);
      setMessage({ type: 'error', text: msg });
    } finally {
      setLoadingSenderEmails(false);
    }

    // Prefill evaluation link from saved draft (optional)
    try {
      const dr = await getMailDraft();
      if (dr.data?.success) setMailEvaluationLink(dr.data.data?.evaluationLink || '');
    } catch (e) {
      // ignore
    }
  };

  const closeSendMailModal = () => {
    setSendMailModalOpen(false);
    setSendMailModalError('');
    setMailGroup(null);
    setSelectedSenderEmailId('');
    setAddingSender(false);
    setNewSenderForm({ email: '', password: '' });
  };

  const handleAddSenderEmail = async () => {
    if (!newSenderForm.email.trim()) {
      setMessage({ type: 'error', text: 'Sender email is required' });
      return;
    }
    if (!newSenderForm.password) {
      setMessage({ type: 'error', text: 'Sender password is required' });
      return;
    }

    setAddingSenderSaving(true);
    try {
      const res = await addSenderEmail({ email: newSenderForm.email, password: newSenderForm.password });
      if (res.data.success) {
        setMessage({ type: 'success', text: 'Sender email added' });
        const created = res.data.data;
        const next = [...senderEmails, created].sort((a, b) => (a.email || '').localeCompare(b.email || ''));
        setSenderEmails(next);
        setSelectedSenderEmailId(created._id);
        setAddingSender(false);
        setNewSenderForm({ email: '', password: '' });
      } else {
        setMessage({ type: 'error', text: res.data.message || 'Error adding sender email' });
      }
    } catch (error) {
      setMessage({ type: 'error', text: error.response?.data?.message || 'Error adding sender email' });
    } finally {
      setAddingSenderSaving(false);
    }
  };

  const handleConfirmSendMail = async () => {
    console.log('[UI] Click: Confirm Send');
    const groupId = mailGroup?._id;
    if (!groupId) return;
    if (sendingMailByGroupId[groupId]) return;

    const hasRecipient = mailRecipientType === 'external'
      ? !!mailGroup?.externalMentor?.email
      : !!mailGroup?.internalMentor?.email;

    if (!hasRecipient) {
      const msg = `Selected ${mailRecipientType} evaluator email is missing for this group.`;
      setSendMailModalError(msg);
      setMessage({ type: 'error', text: msg });
      return;
    }

    // If user is adding a new sender, auto-save it on Send.
    let effectiveSenderEmailId = selectedSenderEmailId;
    if (!effectiveSenderEmailId) {
      if (addingSender) {
        if (!newSenderForm.email.trim()) {
          const msg = 'New sender email is required';
          setSendMailModalError(msg);
          setMessage({ type: 'error', text: msg });
          return;
        }
        if (!newSenderForm.password) {
          const msg = 'New sender password is required';
          setSendMailModalError(msg);
          setMessage({ type: 'error', text: msg });
          return;
        }

        try {
          console.log('[API] addSenderEmail() (auto on Send)', { email: newSenderForm.email });
          const res = await addSenderEmail({ email: newSenderForm.email, password: newSenderForm.password });
          console.log('[API] addSenderEmail() response', res?.data);

          if (!res.data.success) {
            const msg = res.data.message || 'Error adding sender email';
            setSendMailModalError(msg);
            setMessage({ type: 'error', text: msg });
            return;
          }

          const created = res.data.data;
          const next = [...senderEmails, created].sort((a, b) => (a.email || '').localeCompare(b.email || ''));
          setSenderEmails(next);

          effectiveSenderEmailId = created._id;
          setSelectedSenderEmailId(created._id);
          setAddingSender(false);
          setNewSenderForm({ email: '', password: '' });
        } catch (error) {
          const msg = error.response?.data?.message || 'Error adding sender email';
          setSendMailModalError(msg);
          setMessage({ type: 'error', text: msg });
          return;
        }
      } else {
        const msg = isAdmin()
          ? 'Please select a sender email (or add a new one).'
          : 'Please select a sender email. Ask an administrator if the one you need is missing.';
        setSendMailModalError(msg);
        setMessage({ type: 'error', text: msg });
        return;
      }
    }

    const ok = await confirmDialog({
      title: 'Send email?',
      message: 'The evaluator receives the group\'s student list as an Excel attachment. This cannot be recalled.',
      confirmLabel: 'Send',
    });
    if (!ok) return;

    setSendingMailByGroupId(prev => ({ ...prev, [groupId]: true }));
    setSendMailModalError('');
    setMessage({ type: '', text: '' });

    // Validate evaluation link if provided
    if (mailEvaluationLink && mailEvaluationLink.trim()) {
      try {
        new URL(mailEvaluationLink.trim());
      } catch (e) {
        const msg = 'Evaluation Sheet Link is not a valid URL';
        setSendMailModalError(msg);
        setMessage({ type: 'error', text: msg });
        setSendingMailByGroupId(prev => ({ ...prev, [groupId]: false }));
        return;
      }
    }

    try {
      console.log('[API] sendGroupMail()', { groupId, senderEmailId: effectiveSenderEmailId, recipientType: mailRecipientType, evaluationLink: mailEvaluationLink });
      const response = await sendGroupMail(groupId, {
        senderEmailId: effectiveSenderEmailId,
        recipientType: mailRecipientType,
        evaluationLink: mailEvaluationLink,
      });
      console.log('[API] sendGroupMail() response', response?.data);
      if (response.data.success) {
        setMessage({ type: 'success', text: response.data.message || 'Mail sent successfully!' });
        closeSendMailModal();
        await fetchGroups();
      } else {
        const msg = response.data.message || 'Error sending mail';
        setSendMailModalError(msg);
        setMessage({ type: 'error', text: msg });
      }
    } catch (error) {
      const status = error.response?.status;
      const msg = error.response?.data?.message || 'Error sending mail';
      if (status === 409) {
        setMessage({ type: 'info', text: msg });
        closeSendMailModal();
        await fetchGroups();
      } else {
        setSendMailModalError(msg);
        setMessage({ type: 'error', text: msg });
      }
    } finally {
      setSendingMailByGroupId(prev => ({ ...prev, [groupId]: false }));
    }
  };

  const openDraftModal = async () => {
    console.log('[UI] Click: Edit Mail Draft');
    setDraftModalOpen(true);
    setDraftLoading(true);
    setDraftModalError('');
    setMessage({ type: '', text: '' });
    try {
      console.log('[API] getMailDraft()');
      const res = await getMailDraft();
      if (res.data.success) {
        setDraftForm({
          subject: res.data.data?.subject || '',
          body: res.data.data?.body || '',
          evaluationLink: res.data.data?.evaluationLink || '',
        });
      }
    } catch (error) {
      const msg = error.response?.data?.message || 'Error loading mail draft';
      setDraftModalError(msg);
      setMessage({ type: 'error', text: msg });
    } finally {
      setDraftLoading(false);
    }
  };

  const closeDraftModal = () => {
    setDraftModalOpen(false);
    setDraftModalError('');
  };

  const handleSaveDraft = async () => {
    console.log('[UI] Click: Save Draft');
    if (!draftForm.subject.trim()) {
      const msg = 'Subject is required';
      setDraftModalError(msg);
      setMessage({ type: 'error', text: msg });
      return;
    }
    if (!draftForm.body.trim()) {
      const msg = 'Body is required';
      setDraftModalError(msg);
      setMessage({ type: 'error', text: msg });
      return;
    }

    const ok = await confirmDialog({ message: 'Are you sure you want to save changes to the global mail draft?' });
    if (!ok) return;

    setDraftSaving(true);
    try {
      console.log('[API] saveMailDraft()', { subjectLen: draftForm.subject.length, bodyLen: draftForm.body.length, evaluationLink: draftForm.evaluationLink });
      const res = await saveMailDraft({ subject: draftForm.subject, body: draftForm.body, evaluationLink: draftForm.evaluationLink });
      console.log('[API] saveMailDraft() response', res?.data);
      if (res.data.success) {
        setMessage({ type: 'success', text: 'Mail draft saved successfully' });
        closeDraftModal();
      } else {
        const msg = res.data.message || 'Error saving mail draft';
        setDraftModalError(msg);
        setMessage({ type: 'error', text: msg });
      }
    } catch (error) {
      const msg = error.response?.data?.message || 'Error saving mail draft';
      setDraftModalError(msg);
      setMessage({ type: 'error', text: msg });
    } finally {
      setDraftSaving(false);
    }
  };

  const expandAll = () => setExpandedGroups(new Set(groups.map(g => g._id)));
  const collapseAll = () => setExpandedGroups(new Set());

  if (loading) {
    return (
      <div className="page-container">
        <div className="flex items-center justify-center h-64">
          <div className="text-center">
            <div className="loading-spinner mx-auto mb-4"></div>
            <p className="text-sm text-gray-500">Loading groups...</p>
          </div>
        </div>
      </div>
    );
  }

  const totalStudentsAll = groups.reduce((sum, g) => sum + g.studentCount, 0);
  const avgSize = groups.length > 0 ? Math.round(totalStudentsAll / groups.length) : 0;

  const mentorsForAssign = assignMentorType === 'external' ? availableExternalMentors : availableInternalMentors;
  const currentAssignedMentorId = assignMentorType === 'external'
    ? assigningGroup?.externalMentor?._id
    : assigningGroup?.internalMentor?._id;
  const selectableMentorsForAssign = mentorsForAssign.filter(m => !m.isAssigned || m._id === currentAssignedMentorId);

  const missingExaminer = (g) => !g.externalMentor || !g.internalMentor;
  const VIEWS = [
    { key: 'all', label: 'All', test: () => true },
    { key: 'missing', label: 'Missing an examiner', test: missingExaminer },
    { key: 'notMailed', label: 'Not mailed', test: (g) => !g.mailSent },
  ];
  const shownGroups = filteredGroups.filter(VIEWS.find((v) => v.key === view).test);
  const bothAssigned = groups.filter((g) => !missingExaminer(g)).length;
  const mailed = groups.filter((g) => g.mailSent).length;

  return (
    <div className="page-container">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="page-title m-0">Groups &amp; examiners</h1>
          <p className="page-subtitle">Give every group an industry evaluator and a faculty examiner, then mail them their group.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button type="button" onClick={openDraftModal} className="btn-secondary">Mail draft</button>
          {groups.length > 0 && (
            <>
              <button type="button" onClick={handleExportAll} className="btn-secondary">Export all</button>
              <details className="relative">
                <summary className="btn-primary list-none cursor-pointer select-none">All groups ▾</summary>
                <div className="absolute right-0 z-20 mt-2 w-64 bg-white border border-line rounded-xl shadow-lg p-1.5 flex flex-col">
                  <MenuItem onClick={handleAllocateExternalMentorsToAll}>Give every group an industry evaluator</MenuItem>
                  <MenuItem onClick={handleAllocateInternalMentorsToAll}>Give every group a faculty examiner</MenuItem>
                  <MenuItem onClick={handleSyncMentors}>Repair examiner "assigned" flags</MenuItem>
                  <MenuItem onClick={fetchGroups}>Reload</MenuItem>
                  <hr className="my-1 border-line" />
                  <MenuItem danger onClick={handleUnassignAllGroups}>Break up all groups</MenuItem>
                </div>
              </details>
            </>
          )}
        </div>
      </header>

      {message.text && (
        <div className={`alert-${message.type === 'success' ? 'success' : message.type === 'warning' ? 'warning' : message.type === 'info' ? 'info' : 'error'}`} role="status">
          {message.text}
        </div>
      )}

      {groups.length > 0 && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <MiniStat label="Groups" value={groups.length} />
          <MiniStat label="Students in groups" value={totalStudentsAll} hint={`about ${avgSize} per group`} />
          <MiniStat label="Both examiners" value={`${bothAssigned} / ${groups.length}`} warn={bothAssigned < groups.length} />
          <MiniStat label="Mailed" value={`${mailed} / ${groups.length}`} warn={mailed < groups.length} />
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Show">
          {VIEWS.map(({ key, label, test }) => (
            <button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)}
              className={`h-9 px-3.5 rounded-full text-[13px] font-semibold border
                ${view === key ? 'bg-navy text-white border-navy' : 'bg-white text-slate-700 border-slate-300 hover:border-accent-600'}`}
            >
              {label}<span className={`ml-1.5 ${view === key ? 'text-navy-200' : 'text-muted'}`}>{filteredGroups.filter(test).length}</span>
            </button>
          ))}
        </div>
        <label className="relative flex-[1_1_260px]">
          <span className="sr-only">Search groups</span>
          <input type="search" placeholder="Search by student or examiner name" value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)} className="form-input" />
          {searching && <span className="absolute right-3 top-1/2 -translate-y-1/2 loading-spinner" style={{ width: '18px', height: '18px' }} />}
        </label>
        {shownGroups.length > 0 && (
          <div className="flex gap-3 text-[13px] font-semibold">
            <button type="button" onClick={expandAll} className="text-accent-700 hover:underline">Show all students</button>
            <button type="button" onClick={collapseAll} className="text-accent-700 hover:underline">Hide</button>
          </div>
        )}
      </div>

      {shownGroups.length === 0 ? (
        <div className="section-card px-6 py-12 text-center text-sm text-muted">
          {groups.length === 0
            ? <>No groups yet. <a href="/groups">Make groups</a> first.</>
            : searchQuery ? `No groups match "${searchQuery}".` : 'No groups in this view.'}
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {shownGroups.map((group) => {
            const isExpanded = expandedGroups.has(group._id);
            return (
              <article key={group._id} className="section-card overflow-hidden flex flex-col">
                <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-2 border-b border-line">
                  <div className="flex items-center gap-2.5">
                    <h2 className="m-0 text-base font-bold text-ink">{group.groupName}</h2>
                    <span className="badge-blue">{group.studentCount} student{group.studentCount !== 1 ? 's' : ''}</span>
                    {group.mailSent ? <span className="badge-green">Mailed</span> : <span className="badge-gray">Not mailed</span>}
                  </div>
                  <button type="button" onClick={() => toggleGroup(group._id)} aria-expanded={isExpanded}
                    className="text-[13px] font-semibold text-accent-700 hover:underline"
                  >
                    {isExpanded ? 'Hide students' : 'Show students'}
                  </button>
                </div>

                <div className="px-5 py-3 flex flex-col gap-2.5">
                  <ExaminerRow role="Industry evaluator" person={group.externalMentor} tone="bg-attention-100 text-attention-800"
                    onAssign={() => handleAllocateExternalMentorToGroup(group._id, group.groupName)}
                    onPick={() => handleOpenAssignMentorModal(group, 'external')} busy={!!assigningMentorByGroupId[group._id]} />
                  <ExaminerRow role="Faculty examiner" person={group.internalMentor} tone="bg-accent-100 text-blue-800"
                    onAssign={() => handleAllocateInternalMentorToGroup(group._id, group.groupName)}
                    onPick={() => handleOpenAssignMentorModal(group, 'internal')} busy={!!assigningMentorByGroupId[group._id]} />
                </div>

                {isExpanded && (
                  <ul className="m-0 p-0 list-none border-t border-line">
                    {group.students.map((student) => (
                      <li key={student.uid} className="px-5 py-2 border-t border-slate-100 first:border-t-0 flex items-center justify-between gap-3">
                        <div className="flex flex-col min-w-0">
                          <span className="text-sm font-semibold truncate">{student.name}</span>
                          <span className="text-xs text-muted truncate">{student.uid}{student.company ? ` · ${student.company}` : ''}</span>
                        </div>
                        {student.branch && <span className="text-[11px] font-bold text-slate-600 bg-slate-100 rounded px-1.5 py-0.5 shrink-0">{student.branch}</span>}
                      </li>
                    ))}
                  </ul>
                )}

                <div className="mt-auto px-5 py-3 border-t border-line bg-page flex flex-wrap items-center gap-2">
                  <button type="button" onClick={() => handleSendMailToGroupMentor(group)} disabled={!!sendingMailByGroupId[group._id]} className="btn-primary h-9">
                    {sendingMailByGroupId[group._id] ? 'Sending…' : group.mailSent ? 'Mail again' : 'Send mail'}
                  </button>
                  <button type="button" onClick={() => handleOpenEditModal(group)} className="btn-secondary h-9">Edit</button>
                  <button type="button" onClick={() => handleExportSingleGroup(group)} className="btn-secondary h-9">Export</button>
                  <button type="button" onClick={() => handleUnassignGroup(group)} className="ml-auto text-[13px] font-semibold text-red-700 hover:underline">Break up</button>
                </div>
              </article>
            );
          })}
        </div>
      )}
      {/* Edit Group Modal */}
      {editModalOpen && (
        <div className="fixed inset-0 bg-navy/50 flex items-center justify-center z-50 p-4" role="dialog" aria-modal="true">
          <div className="bg-white rounded-card border border-line shadow-xl w-full max-w-md">
            <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200">
              <h2 className="section-title m-0">Edit Group</h2>
              <button onClick={handleCloseEditModal} aria-label="Close" className="text-muted hover:text-ink text-xl leading-none">&times;</button>
            </div>
            <div className="px-6 py-5 space-y-4">
              <div>
                <label className="form-label">Group Name <span className="text-red-500">*</span></label>
                <input
                  type="text"
                  value={editFormData.name}
                  onChange={(e) => setEditFormData({ ...editFormData, name: e.target.value })}
                  className="form-input"
                  placeholder="Enter group name"
                />
              </div>
              <div>
                <label className="form-label">External Evaluator (Industry)</label>
                <select
                  value={editFormData.externalMentor || ''}
                  onChange={(e) => setEditFormData({ ...editFormData, externalMentor: e.target.value })}
                  className="form-select"
                >
                  <option value="">— No External Evaluator —</option>
                  {availableExternalMentors.map((mentor) => (
                    <option key={mentor._id} value={mentor._id}>{mentor.name} ({mentor.company})</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="form-label">Internal Examiner (Faculty)</label>
                <select
                  value={editFormData.internalMentor || ''}
                  onChange={(e) => setEditFormData({ ...editFormData, internalMentor: e.target.value })}
                  className="form-select"
                >
                  <option value="">— No Internal Examiner —</option>
                  {availableInternalMentors.map((mentor) => (
                    <option key={mentor._id} value={mentor._id}>{mentor.name} ({mentor.department || 'Faculty'})</option>
                  ))}
                </select>
              </div>
              {editingGroup && (
                <div className="alert-info">
                  <strong>Students in this group:</strong> {editingGroup.students?.length || 0}
                </div>
              )}
            </div>
            <div className="flex gap-3 px-6 py-4 border-t border-gray-200">
              <button onClick={handleSaveGroupEdit} disabled={saving} className="btn-primary flex-1">
                {saving ? 'Saving...' : 'Save Changes'}
              </button>
              <button onClick={handleCloseEditModal} disabled={saving} className="btn-secondary flex-1">Cancel</button>
            </div>
          </div>
        </div>
      )}

      {/* Assign/Change Mentor Modal */}
      {assignMentorModalOpen && assigningGroup && (
        <div className="fixed inset-0 bg-navy/50 flex items-center justify-center z-50 p-4" role="dialog" aria-modal="true">
          <div className="bg-white rounded-card border border-line shadow-xl w-full max-w-md">
            <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200">
              <h2 className="section-title m-0">
                {assigningGroup.externalMentor ? 'Change Evaluator' : 'Assign Evaluator'}
              </h2>
              <button onClick={handleCloseAssignMentorModal} aria-label="Close" className="text-muted hover:text-ink text-xl leading-none">&times;</button>
            </div>

            <div className="px-6 py-5 space-y-4">
              <div className="alert-info">
                <strong>Group:</strong> {assigningGroup.groupName}
              </div>

              <div>
                <label className="form-label">Evaluator Type</label>
                <select
                  value={assignMentorType}
                  onChange={(e) => handleAssignMentorTypeChange(e.target.value)}
                  className="form-select"
                >
                  <option value="external">External Evaluator</option>
                  <option value="internal">Internal Examiner</option>
                </select>
              </div>

              <div>
                <label className="form-label">Select Evaluator <span className="text-red-500">*</span></label>
                <select
                  value={selectedMentorId}
                  onChange={(e) => setSelectedMentorId(e.target.value)}
                  className="form-select"
                >
                  <option value="">— Select an evaluator —</option>
                  {selectableMentorsForAssign.map((mentor) => (
                    <option key={mentor._id} value={mentor._id}>
                      {mentor.name} ({mentor.email})
                    </option>
                  ))}
                </select>
                {selectableMentorsForAssign.length === 0 && (
                  <p className="mt-1 text-xs text-gray-500">No evaluators available.</p>
                )}
              </div>

              <p className="text-xs text-gray-500">
                Only unassigned evaluators are shown (plus the current evaluator).
              </p>
            </div>

            <div className="flex gap-3 px-6 py-4 border-t border-gray-200">
              <button
                onClick={handleConfirmAssignMentor}
                disabled={!!assigningMentorByGroupId[assigningGroup._id] || selectableMentorsForAssign.length === 0}
                className="btn-primary flex-1"
              >
                {assigningMentorByGroupId[assigningGroup._id] ? 'Saving...' : 'Save'}
              </button>
              <button
                onClick={handleCloseAssignMentorModal}
                disabled={!!assigningMentorByGroupId[assigningGroup._id]}
                className="btn-secondary flex-1"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Mail Draft Modal */}
      {draftModalOpen && (
        <div className="fixed inset-0 bg-navy/50 flex items-center justify-center z-50 p-4" role="dialog" aria-modal="true">
          <div className="bg-white rounded-card border border-line shadow-xl w-full max-w-lg">
            <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200">
              <h2 className="section-title m-0">Edit Mail Draft</h2>
              <button onClick={closeDraftModal} aria-label="Close" className="text-muted hover:text-ink text-xl leading-none">&times;</button>
            </div>
            <div className="px-6 py-5 space-y-4">
              {!!draftModalError && (
                <div className="alert-error">
                  {draftModalError}
                </div>
              )}
              {draftLoading ? (
                <div className="text-center py-10">
                  <div className="loading-spinner mx-auto mb-3"></div>
                  <p className="text-sm text-gray-500">Loading draft...</p>
                </div>
              ) : (
                <>
                  <div>
                    <label className="form-label">Subject <span className="text-red-500">*</span></label>
                    <input
                      type="text"
                      value={draftForm.subject}
                      onChange={(e) => setDraftForm({ ...draftForm, subject: e.target.value })}
                      className="form-input"
                      placeholder="Enter subject"
                    />
                  </div>
                  <div>
                    <label className="form-label">Body <span className="text-red-500">*</span></label>
                    <textarea
                      value={draftForm.body}
                      onChange={(e) => setDraftForm({ ...draftForm, body: e.target.value })}
                      className="form-input"
                      style={{ minHeight: '160px' }}
                      placeholder="Enter email body"
                    />
                      <p className="mt-1 text-xs text-gray-500">
                        Optional placeholders: {'{{mentorName}}'}, {'{{mentorEmail}}'}, {'{{groupName}}'}
                      </p>
                  </div>
                  <div>
                    <label className="form-label">Evaluation Sheet Link (Google Sheets/Docs)</label>
                    <input
                      type="url"
                      value={draftForm.evaluationLink}
                      onChange={(e) => setDraftForm({ ...draftForm, evaluationLink: e.target.value })}
                      className="form-input"
                      placeholder="https://docs.google.com/.."
                    />
                    <p className="mt-1 text-xs text-gray-500">Optional. Clickable link will be inserted into the sent email.</p>
                  </div>
                </>
              )}
            </div>
            <div className="flex gap-3 px-6 py-4 border-t border-gray-200">
              <button onClick={handleSaveDraft} disabled={draftSaving || draftLoading} className="btn-primary flex-1">
                {draftSaving ? 'Saving...' : 'Save Draft'}
              </button>
              <button onClick={closeDraftModal} disabled={draftSaving} className="btn-secondary flex-1">Cancel</button>
            </div>
          </div>
        </div>
      )}

      {/* Send Mail Modal */}
      {sendMailModalOpen && mailGroup && (
        <div className="fixed inset-0 bg-navy/50 flex items-center justify-center z-50 p-4" role="dialog" aria-modal="true">
          <div className="bg-white rounded-card border border-line shadow-xl w-full max-w-md">
            <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200">
              <h2 className="section-title m-0">Send Mail</h2>
              <button onClick={closeSendMailModal} aria-label="Close" className="text-muted hover:text-ink text-xl leading-none">&times;</button>
            </div>

            <div className="px-6 py-5 space-y-4">
              {!!sendMailModalError && (
                <div className="alert-error">
                  {sendMailModalError}
                </div>
              )}
              <div className="alert-info">
                <strong>Group:</strong> {mailGroup.groupName}
              </div>

              <div>
                <label className="form-label">Send To</label>
                <select
                  value={mailRecipientType}
                  onChange={(e) => setMailRecipientType(e.target.value)}
                  className="form-select"
                >
                  <option value="external">External Evaluator</option>
                  <option value="internal">Internal Examiner</option>
                </select>
                <p className="mt-1 text-xs text-gray-500">
                  External: {mailGroup.externalMentor?.email || '—'} | Internal: {mailGroup.internalMentor?.email || '—'}
                </p>
              </div>

              <div>
                <label className="form-label">Sender Email</label>
                {loadingSenderEmails ? (
                  <div className="flex items-center gap-2 text-sm text-gray-500">
                    <div className="loading-spinner" style={{ width: '18px', height: '18px' }}></div>
                    Loading sender emails...
                  </div>
                ) : (
                  <select
                    value={selectedSenderEmailId}
                    onChange={(e) => {
                      const value = e.target.value;
                      if (value === '__add__') {
                        setAddingSender(true);
                        setSelectedSenderEmailId('');
                      } else {
                        setAddingSender(false);
                        setSelectedSenderEmailId(value);
                      }
                    }}
                    className="form-select"
                  >
                    <option value="">— Select sender email —</option>
                    {senderEmails.map(s => (
                      <option key={s._id} value={s._id}>{s.email}</option>
                    ))}
                    {/* Storing mail credentials is admin only (enforced server-side too). */}
                    {isAdmin() && <option value="__add__">+ Add New Sender Email</option>}
                  </select>
                )}
              </div>

              {addingSender && (
                <div className="section-card" style={{ marginBottom: 0 }}>
                  <div className="section-card-body space-y-3">
                    <div>
                      <label className="form-label">New Sender Email <span className="text-red-500">*</span></label>
                      <input
                        type="email"
                        value={newSenderForm.email}
                        onChange={(e) => setNewSenderForm({ ...newSenderForm, email: e.target.value })}
                        className="form-input"
                        placeholder="sender@example.com"
                      />
                    </div>
                    <div>
                      <label className="form-label">Password <span className="text-red-500">*</span></label>
                      <input
                        type="password"
                        value={newSenderForm.password}
                        onChange={(e) => setNewSenderForm({ ...newSenderForm, password: e.target.value })}
                        className="form-input"
                        placeholder="App password / SMTP password"
                      />
                      <p className="mt-1 text-xs text-gray-500">Password is encrypted before storing.</p>
                    </div>
                    <button
                      onClick={handleAddSenderEmail}
                      disabled={addingSenderSaving}
                      className="btn-secondary"
                      style={{ width: '100%' }}
                    >
                      {addingSenderSaving ? 'Adding...' : 'Add Sender Email'}
                    </button>
                  </div>
                </div>
              )}
              <div>
                <label className="form-label">Evaluation Sheet Link (editable before send)</label>
                <input
                  type="url"
                  value={mailEvaluationLink}
                  onChange={(e) => setMailEvaluationLink(e.target.value)}
                  className="form-input"
                  placeholder="https://docs.google.com/..."
                />
                <p className="mt-1 text-xs text-gray-500">This link will be inserted into the email you send to the evaluator. You can edit it here before sending.</p>
              </div>
            </div>

            <div className="flex gap-3 px-6 py-4 border-t border-gray-200">
              <button
                onClick={handleConfirmSendMail}
                disabled={!!sendingMailByGroupId[mailGroup._id] || loadingSenderEmails}
                className="btn-primary flex-1"
              >
                {sendingMailByGroupId[mailGroup._id] ? 'Sending...' : 'Send'}
              </button>
              <button onClick={closeSendMailModal} disabled={!!sendingMailByGroupId[mailGroup._id]} className="btn-secondary flex-1">Cancel</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

// Layout pieces ("SPIT Navy" design, approved 2026-11-02).

const MiniStat = ({ label, value, hint, warn }) => (
  <div className={`bg-white border rounded-xl px-4 py-3 flex flex-col ${warn ? 'border-attention-200' : 'border-line'}`}>
    <span className="text-xs font-semibold text-muted">{label}</span>
    <span className={`text-xl font-extrabold ${warn ? 'text-attention-800' : 'text-navy'}`}>{value}</span>
    {hint && <span className="text-xs text-muted">{hint}</span>}
  </div>
);

// A menu entry that closes its <details> menu before running.
const MenuItem = ({ onClick, danger, children }) => (
  <button
    type="button"
    onClick={(e) => { e.currentTarget.closest('details').open = false; onClick(); }}
    className={`text-left px-3 py-2 rounded-lg text-sm font-medium hover:bg-page ${danger ? 'text-red-700' : 'text-ink'}`}
  >
    {children}
  </button>
);

const initials = (name) => String(name || '?').split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();

const ExaminerRow = ({ role, person, tone, onAssign, onPick, busy }) => (
  <div className="flex items-center gap-3">
    <span className={`w-9 h-9 rounded-full text-xs font-bold flex items-center justify-center shrink-0 ${person ? tone : 'bg-slate-100 text-slate-400'}`} aria-hidden="true">
      {person ? initials(person.name) : '?'}
    </span>
    <div className="flex flex-col min-w-0 flex-1">
      <span className={`text-sm font-semibold truncate ${person ? '' : 'text-attention-800'}`}>{person ? person.name : 'Not assigned'}</span>
      <span className="text-xs text-muted truncate">{role}{person?.email ? ` · ${person.email}` : ''}</span>
    </div>
    <div className="flex gap-3 text-[13px] font-semibold shrink-0">
      {!person && <button type="button" onClick={onAssign} className="text-accent-700 hover:underline">Assign at random</button>}
      <button type="button" onClick={onPick} disabled={busy} className="text-accent-700 hover:underline disabled:opacity-50">{person ? 'Change' : 'Pick'}</button>
    </div>
  </div>
);

export default AllGroups;
