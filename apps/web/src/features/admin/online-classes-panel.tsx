'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Video,
  Youtube,
  Trash2,
  Plus,
  Copy,
  Check,
  Eye,
  EyeOff,
  ExternalLink,
  Pencil,
  X,
  Calendar,
  Trophy,
  BookOpen,
  Users,
  ClipboardCheck,
  UserPlus,
  Clock3,
  FileCheck2,
  Link2,
  Unlink,
  RefreshCw,
  HardDrive,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useUser } from '@/components/providers';
import { EssayGradingModal } from './essay-grading-modal';
import { SessionAttendanceModal } from './session-attendance-modal';

type AdminClassSession = {
  id: string;
  title: string;
  description: string;
  startsAt: string;
  endsAt: string;
  meetUrl: string;
  youtubeUrl: string | null;
  googleEventId?: string | null;
  googleDriveFileId?: string | null;
  minAttendanceMinutes?: number;
  attendanceSyncedAt?: string | null;
  attendancePresentCount?: number;
  attendanceTotalCount?: number;
  teacherInMeet?: boolean;
  actualEndedAt?: string | null;
  isOvertime?: boolean;
  status: 'UPCOMING' | 'LIVE' | 'ENDED';
};

type GoogleIntegrationStatus = {
  configured: boolean;
  connected: boolean;
  email: string | null;
  redirectUri: string;
  updatedAt: string | null;
};

type AdminClassContest = {
  id: string;
  code: string;
  title: string;
  examId: string | null;
  startsAt: string;
  endsAt: string;
  timeLimitMinutes: number | null;
  status: 'UPCOMING' | 'RUNNING' | 'ENDED';
};

type AssignedTeacher = {
  id: string;
  username: string;
  fullName: string;
  email?: string;
  roles?: string[];
};

type AdminOnlineClass = {
  id: string;
  title: string;
  subjectName: string;
  teacherName: string;
  teachers?: AssignedTeacher[];
  description: string;
  startsAt: string;
  endsAt: string;
  meetUrl: string;
  youtubeUrl: string | null;
  accessMode: 'OPEN_TO_ALLOWED' | 'RESTRICTED';
  allowedGrades: number[];
  allowedClasses: string[];
  published: boolean;
  status: 'UPCOMING' | 'LIVE' | 'ENDED';
  memberCount: number;
  sessions: AdminClassSession[];
  contests: AdminClassContest[];
};

type ClassMember = {
  id: string;
  userId: string;
  username: string;
  fullName: string;
  email?: string;
  grade: number | null;
  className: string;
  examAccess: boolean;
  active: boolean;
  addedAt: string;
};

type ClassSubmission = {
  attemptId: string;
  contestCode: string;
  contestTitle: string;
  examTitle: string;
  userId: string;
  username: string;
  fullName: string;
  className: string;
  status: string;
  score: number | null;
  pendingManual?: boolean;
  maxPoints: number;
  startedAt: string;
  submittedAt: string | null;
  elapsedSeconds: number;
};

type ContestOption = {
  id: string;
  code: string;
  title: string;
  onlineClassId?: string | null;
  startsAt: string;
  endsAt: string;
};

function toLocalInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatSessionEndTime(startsAt: string, endsAt: string): string {
  const s = new Date(startsAt);
  const e = new Date(endsAt);
  const sameDay =
    s.getFullYear() === e.getFullYear() &&
    s.getMonth() === e.getMonth() &&
    s.getDate() === e.getDate();
  return sameDay
    ? e.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
    : e.toLocaleString('vi-VN');
}

export function OnlineClassesPanel() {
  const user = useUser();
  const isSuperAdmin = Boolean(user.data?.roles?.includes('ADMIN'));
  const queryClient = useQueryClient();
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // List & selection state
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'LIVE' | 'UPCOMING' | 'ENDED'>('ALL');
  const [formOpen, setFormOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [selectedClassId, setSelectedClassId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<'sessions' | 'members' | 'contests' | 'submissions'>(
    'sessions',
  );
  const [gradingAttemptId, setGradingAttemptId] = useState<string | null>(null);
  const [attendanceSession, setAttendanceSession] = useState<{
    classId: string;
    sessionId: string;
    classTitle: string;
  } | null>(null);

  // Inline YouTube editor & Drive recording sync drawer for sessions
  const [youtubeEditId, setYoutubeEditId] = useState<string | null>(null);
  const [youtubeDraft, setYoutubeDraft] = useState('');
  const [driveSyncId, setDriveSyncId] = useState<string | null>(null);
  const [driveLinkDraft, setDriveLinkDraft] = useState('');

  // Create / Edit Class form state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [subjectName, setSubjectName] = useState('Ngữ văn');
  const [teacherName, setTeacherName] = useState('');
  const [selectedTeacherIds, setSelectedTeacherIds] = useState<string[]>([]);
  const [description, setDescription] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [meetUrl, setMeetUrl] = useState('');
  const [accessMode, setAccessMode] = useState<'OPEN_TO_ALLOWED' | 'RESTRICTED'>('OPEN_TO_ALLOWED');
  const [allowedGrades, setAllowedGrades] = useState('');
  const [allowedClasses, setAllowedClasses] = useState('');

  // Add / Edit Session form state
  const [sessionFormOpen, setSessionFormOpen] = useState(false);
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [sessionTitle, setSessionTitle] = useState('');
  const [sessionStartsAt, setSessionStartsAt] = useState('');
  const [sessionEndsAt, setSessionEndsAt] = useState('');
  const [sessionMeetUrl, setSessionMeetUrl] = useState('');
  const [sessionDesc, setSessionDesc] = useState('');
  const [autoCreateGoogleMeet, setAutoCreateGoogleMeet] = useState(true);

  // Add Member form & filter state
  const [memberMode, setMemberMode] = useState<'username' | 'className' | 'grade'>('username');
  const [memberInput, setMemberInput] = useState('');
  const [memberSearch, setMemberSearch] = useState('');

  // Assign Contest state
  const [assignContestId, setAssignContestId] = useState('');

  const googleQuery = useQuery({
    queryKey: ['admin-google-status'],
    queryFn: () => api<GoogleIntegrationStatus>('/admin/google/status'),
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sp = new URLSearchParams(window.location.search);
    const status = sp.get('google');
    if (!status) return;
    if (status === 'connected') {
      setNotice({
        kind: 'success',
        text: 'Đã kết nối tài khoản Google thành công. Bạn có thể tạo phòng Meet, gửi lời mời email và đồng bộ video ghi hình từ Drive.',
      });
      void queryClient.invalidateQueries({ queryKey: ['admin-google-status'] });
    } else if (status === 'cancelled') {
      setNotice({ kind: 'error', text: 'Bạn đã hủy quá trình kết nối tài khoản Google.' });
    } else if (status === 'no_refresh_token') {
      setNotice({
        kind: 'error',
        text: 'Google chưa cấp mã làm mới phiên đăng nhập. Vui lòng kết nối lại và cấp đủ quyền Lịch Google và Google Drive.',
      });
    } else {
      setNotice({
        kind: 'error',
        text: 'Kết nối tài khoản Google thất bại. Vui lòng kiểm tra cấu hình kết nối Google trên máy chủ.',
      });
    }
    sp.delete('google');
    const clean = sp.toString();
    window.history.replaceState(
      {},
      '',
      `${window.location.pathname}${clean ? `?${clean}` : ''}`,
    );
  }, [queryClient]);

  const teachersQuery = useQuery({
    queryKey: ['admin-online-class-teachers'],
    queryFn: () => api<{ items: AssignedTeacher[] }>('/admin/online-classes/teachers'),
  });

  const listQuery = useQuery({
    queryKey: ['admin-online-classes'],
    queryFn: () => api<{ items: AdminOnlineClass[] }>('/admin/online-classes'),
    refetchInterval: 60_000,
  });

  const contestsQuery = useQuery({
    queryKey: ['admin-contests-for-class'],
    queryFn: () => api<{ items: ContestOption[] }>('/admin/contests'),
  });

  const allItems = listQuery.data?.items ?? [];
  const filteredItems = allItems.filter((item) => {
    if (statusFilter !== 'ALL' && item.status !== statusFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        item.title.toLowerCase().includes(q) ||
        item.subjectName.toLowerCase().includes(q) ||
        item.teacherName.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const selectedClass =
    filteredItems.find((c) => c.id === selectedClassId) ?? filteredItems[0] ?? null;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setEditingSessionId(null);
    setSessionTitle('');
    setSessionStartsAt('');
    setSessionEndsAt('');
    setSessionMeetUrl('');
    setSessionDesc('');
    setYoutubeEditId(null);
    setYoutubeDraft('');
    setDriveSyncId(null);
    setDriveLinkDraft('');
    setMemberSearch('');
    setAssignContestId('');
  }, [selectedClass?.id]);

  const membersQuery = useQuery({
    queryKey: ['admin-online-class-members', selectedClass?.id],
    queryFn: () =>
      api<{ items: ClassMember[] }>(`/admin/online-classes/${selectedClass!.id}/members`),
    enabled: Boolean(selectedClass?.id) && detailTab === 'members',
  });

  const submissionsQuery = useQuery({
    queryKey: ['admin-online-class-submissions', selectedClass?.id],
    queryFn: () =>
      api<{
        stats: { totalAttempts: number; submittedCount: number; averageScore: number | null };
        items: ClassSubmission[];
      }>(`/admin/online-classes/${selectedClass!.id}/submissions`),
    enabled: Boolean(selectedClass?.id) && detailTab === 'submissions',
  });

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: ['admin-online-classes'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-online-classes-options'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-online-classes-filter'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-contests-for-class'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-contests'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-users'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-attempts'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-attempt-grade'] });
    if (selectedClass?.id) {
      void queryClient.invalidateQueries({
        queryKey: ['admin-online-class-members', selectedClass.id],
      });
      void queryClient.invalidateQueries({
        queryKey: ['admin-online-class-submissions', selectedClass.id],
      });
    }
  }

  function resetForm() {
    setEditingId(null);
    setTitle('');
    setSubjectName('Ngữ văn');
    setTeacherName(user.data?.fullName ?? '');
    setSelectedTeacherIds(user.data?.id ? [user.data.id] : []);
    setDescription('');
    const now = new Date();
    const end = new Date(now.getTime() + 90 * 24 * 3600 * 1000);
    setStartsAt(toLocalInput(now));
    setEndsAt(toLocalInput(end));
    setMeetUrl('');
    setAccessMode('OPEN_TO_ALLOWED');
    setAllowedGrades('');
    setAllowedClasses('');
  }

  function openCreateForm() {
    resetForm();
    setFormOpen(true);
  }

  function startEdit(item: AdminOnlineClass) {
    setEditingId(item.id);
    setTitle(item.title);
    setSubjectName(item.subjectName);
    setTeacherName(item.teacherName);
    setSelectedTeacherIds((item.teachers ?? []).map((t) => t.id));
    setDescription(item.description);
    setStartsAt(toLocalInput(new Date(item.startsAt)));
    setEndsAt(toLocalInput(new Date(item.endsAt)));
    setMeetUrl(item.meetUrl);
    setAccessMode(item.accessMode);
    setAllowedGrades(item.allowedGrades.join(', '));
    setAllowedClasses(item.allowedClasses.join(', '));
    setFormOpen(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function resetSessionForm() {
    setSessionFormOpen(false);
    setEditingSessionId(null);
    setSessionTitle('');
    setSessionStartsAt('');
    setSessionEndsAt('');
    setSessionMeetUrl('');
    setSessionDesc('');
  }

  function applySessionPreset(preset: 'TONIGHT' | 'TOMORROW') {
    const start = new Date();
    if (preset === 'TONIGHT') {
      start.setHours(19, 30, 0, 0);
      if (start.getTime() < Date.now()) start.setDate(start.getDate() + 1);
    } else {
      start.setDate(start.getDate() + 1);
      start.setHours(19, 30, 0, 0);
    }
    const end = new Date(start.getTime() + 90 * 60000);
    setSessionStartsAt(toLocalInput(start));
    setSessionEndsAt(toLocalInput(end));
  }

  function startEditSession(s: AdminClassSession) {
    setSessionFormOpen(true);
    setEditingSessionId(s.id);
    setSessionTitle(s.title);
    setSessionStartsAt(toLocalInput(new Date(s.startsAt)));
    setSessionEndsAt(toLocalInput(new Date(s.endsAt)));
    setSessionMeetUrl(s.meetUrl);
    setSessionDesc(s.description);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!startsAt || !endsAt) {
      setNotice({ kind: 'error', text: 'Vui lòng chọn thời gian bắt đầu và kết thúc.' });
      return;
    }
    if (new Date(endsAt).getTime() <= new Date(startsAt).getTime()) {
      setNotice({ kind: 'error', text: 'Thời gian kết thúc phải sau thời gian bắt đầu.' });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const gradeTokens = allowedGrades
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const invalidGrade = gradeTokens.find((tok) => {
        const n = Number(tok);
        return !Number.isInteger(n) || n < 10 || n > 12;
      });
      if (accessMode === 'RESTRICTED' && invalidGrade) {
        setNotice({
          kind: 'error',
          text: `Khối lớp "${invalidGrade}" không hợp lệ. Chỉ nhập số nguyên 10, 11 hoặc 12.`,
        });
        setBusy(false);
        return;
      }
      const grades =
        accessMode === 'RESTRICTED' ? Array.from(new Set(gradeTokens.map((t) => Number(t)))) : [];
      const classes =
        accessMode === 'RESTRICTED'
          ? allowedClasses
              .split(',')
              .map((s) => s.trim().toUpperCase())
              .filter(Boolean)
          : [];

      const availableTeachers = teachersQuery.data?.items ?? [];
      const selectedTeacherNames = availableTeachers
        .filter((t) => selectedTeacherIds.includes(t.id))
        .map((t) => t.fullName)
        .join(', ');

      const payload = {
        title: title.trim(),
        subjectName: subjectName.trim(),
        teacherName: (teacherName.trim() || selectedTeacherNames || 'Giáo viên phụ trách').trim(),
        ...(isSuperAdmin || !editingId ? { teacherIds: selectedTeacherIds } : {}),
        description: description.trim(),
        startsAt: new Date(startsAt).toISOString(),
        endsAt: new Date(endsAt).toISOString(),
        meetUrl: (meetUrl.trim() || 'https://meet.google.com/new').trim(),
        accessMode,
        allowedGrades: grades,
        allowedClasses: classes,
      };

      if (editingId) {
        await api(`/admin/online-classes/${editingId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setNotice({ kind: 'success', text: `Đã cập nhật lớp học "${payload.title}".` });
      } else {
        const created = await api<{ id: string }>('/admin/online-classes', {
          method: 'POST',
          body: JSON.stringify({ ...payload, published: true }),
        });
        if (created?.id) setSelectedClassId(created.id);
        setNotice({ kind: 'success', text: `Đã tạo lớp học trực tuyến "${payload.title}".` });
      }
      resetForm();
      setFormOpen(false);
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Lưu lớp học trực tuyến thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveSession(e: FormEvent, cls: AdminOnlineClass) {
    e.preventDefault();
    if (!sessionStartsAt || !sessionEndsAt) {
      setNotice({ kind: 'error', text: 'Vui lòng chọn giờ bắt đầu và kết thúc buổi học.' });
      return;
    }
    if (new Date(sessionEndsAt).getTime() <= new Date(sessionStartsAt).getTime()) {
      setNotice({ kind: 'error', text: 'Giờ kết thúc phải sau giờ bắt đầu.' });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const existingSession = editingSessionId
        ? cls.sessions.find((s) => s.id === editingSessionId)
        : undefined;
      const body = {
        title: sessionTitle.trim(),
        description: sessionDesc.trim(),
        startsAt: new Date(sessionStartsAt).toISOString(),
        endsAt: new Date(sessionEndsAt).toISOString(),
        meetUrl: (sessionMeetUrl.trim() || existingSession?.meetUrl || cls.meetUrl).trim(),
        ...(!editingSessionId
          ? { autoMeetEnabled: Boolean(autoCreateGoogleMeet && !sessionMeetUrl.trim()) }
          : {}),
      };
      if (editingSessionId) {
        await api(`/admin/online-classes/${cls.id}/sessions/${editingSessionId}`, {
          method: 'PATCH',
          body: JSON.stringify(body),
        });
        setNotice({ kind: 'success', text: `Đã cập nhật buổi học "${body.title}".` });
      } else {
        const created = await api<{ id: string }>(`/admin/online-classes/${cls.id}/sessions`, {
          method: 'POST',
          body: JSON.stringify(body),
        });
        if (
          created?.id &&
          googleQuery.data?.connected &&
          autoCreateGoogleMeet &&
          !sessionMeetUrl.trim()
        ) {
          try {
            const g = await api<{
              invitedCount: number;
              missingEmailCount: number;
            }>(`/admin/online-classes/${cls.id}/sessions/${created.id}/google-meet`, {
              method: 'POST',
            });
            const warn =
              g.missingEmailCount > 0
                ? ` (${g.missingEmailCount} học sinh chưa có email).`
                : '.';
            setNotice({
              kind: 'success',
              text: `Đã thêm buổi học "${body.title}", tự tạo Google Meet và mời ${g.invitedCount} email học sinh${warn}`,
            });
          } catch (gErr) {
            setNotice({
              kind: 'error',
              text: `Đã thêm buổi học "${body.title}", nhưng tạo Google Meet tự động thất bại: ${gErr instanceof Error ? gErr.message : 'Lỗi kết nối Google.'} Bạn có thể bấm "Tạo Meet + Mời email" để thử lại.`,
            });
          }
        } else {
          setNotice({ kind: 'success', text: `Đã thêm buổi học "${body.title}" vào lớp.` });
        }
      }
      resetSessionForm();
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Lưu buổi học thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleAddMember(e: FormEvent, cls: AdminOnlineClass) {
    e.preventDefault();
    const rawVal = memberMode === 'grade' ? memberInput || '12' : memberInput.trim();
    if (!rawVal) return;
    setBusy(true);
    setNotice(null);
    try {
      const payload =
        memberMode === 'username'
          ? { username: rawVal }
          : memberMode === 'className'
            ? { className: rawVal }
            : { grade: Number(rawVal) };
      const res = await api<{ addedCount: number; matchedCount: number }>(
        `/admin/online-classes/${cls.id}/members`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      );
      if (memberMode !== 'grade') setMemberInput('');
      setNotice({
        kind: 'success',
        text: `Đã thêm ${res.addedCount} học sinh mới (khớp ${res.matchedCount}) vào lớp "${cls.title}".`,
      });
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Thêm học sinh vào lớp thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveMember(cls: AdminOnlineClass, m: ClassMember) {
    if (!window.confirm(`Xóa học sinh "${m.fullName}" (${m.username}) khỏi lớp "${cls.title}"?`))
      return;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/online-classes/${cls.id}/members/${m.userId}`, { method: 'DELETE' });
      setNotice({ kind: 'success', text: `Đã xóa "${m.fullName}" khỏi lớp.` });
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Xóa học sinh khỏi lớp thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveSessionYoutube(clsId: string, session: AdminClassSession) {
    const url = youtubeDraft.trim() || null;
    if (url && !/^https:\/\//i.test(url)) {
      setNotice({ kind: 'error', text: 'Liên kết video phải bắt đầu bằng https://' });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/online-classes/${clsId}/sessions/${session.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ youtubeUrl: url }),
      });
      setYoutubeEditId(null);
      setYoutubeDraft('');
      setNotice({
        kind: 'success',
        text: url
          ? `Đã lưu video xem lại cho "${session.title}".`
          : `Đã gỡ video xem lại cho "${session.title}".`,
      });
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Cập nhật video xem lại thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteSession(clsId: string, session: AdminClassSession) {
    if (!window.confirm(`Xóa buổi học "${session.title}"?`)) return;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/online-classes/${clsId}/sessions/${session.id}`, { method: 'DELETE' });
      if (editingSessionId === session.id) resetSessionForm();
      if (youtubeEditId === session.id) setYoutubeEditId(null);
      if (driveSyncId === session.id) setDriveSyncId(null);
      setNotice({ kind: 'success', text: `Đã xóa buổi học "${session.title}".` });
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Xóa buổi học thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleAssignContest(cls: AdminOnlineClass) {
    if (!assignContestId) return;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/online-classes/${cls.id}/contests`, {
        method: 'POST',
        body: JSON.stringify({ contestId: assignContestId }),
      });
      setAssignContestId('');
      setNotice({ kind: 'success', text: `Đã gán kỳ thi vào "${cls.title}".` });
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Gán kỳ thi thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleUnassignContest(cls: AdminOnlineClass, contest: AdminClassContest) {
    if (!window.confirm(`Gỡ kỳ thi "${contest.title}" khỏi lớp "${cls.title}"?`)) return;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/online-classes/${cls.id}/contests/${contest.id}`, { method: 'DELETE' });
      setNotice({ kind: 'success', text: `Đã gỡ kỳ thi "${contest.title}" khỏi lớp.` });
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Gỡ kỳ thi thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleTogglePublished(item: AdminOnlineClass) {
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/online-classes/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ published: !item.published }),
      });
      setNotice({
        kind: 'success',
        text: `Đã ${!item.published ? 'hiển thị' : 'ẩn'} lớp "${item.title}".`,
      });
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Cập nhật trạng thái hiển thị thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(item: AdminOnlineClass) {
    if (!window.confirm(`Xóa lớp học "${item.title}" cùng toàn bộ lịch học và danh sách lớp?`))
      return;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/online-classes/${item.id}`, { method: 'DELETE' });
      setNotice({ kind: 'success', text: `Đã xóa lớp học "${item.title}".` });
      if (editingId === item.id) {
        resetForm();
        setFormOpen(false);
      }
      if (selectedClassId === item.id) setSelectedClassId(null);
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Xóa lớp học thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyUrl(id: string, url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(id);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedId(null), 2000);
    } catch {
      setNotice({ kind: 'error', text: 'Không sao chép được liên kết phòng học.' });
    }
  }

  async function handleConnectGoogle() {
    setBusy(true);
    setNotice(null);
    try {
      const res = await api<{ url: string }>('/admin/google/auth-url');
      window.location.assign(res.url);
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Không khởi tạo được liên kết đăng nhập Google.',
      });
      setBusy(false);
    }
  }

  async function handleDisconnectGoogle() {
    if (!window.confirm('Ngắt kết nối tài khoản Google khỏi hệ thống?')) return;
    setBusy(true);
    setNotice(null);
    try {
      await api('/admin/google/disconnect', { method: 'DELETE' });
      void queryClient.invalidateQueries({ queryKey: ['admin-google-status'] });
      setNotice({ kind: 'success', text: 'Đã ngắt kết nối tài khoản Google.' });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Ngắt kết nối Google thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleGoogleMeetSync(clsId: string, session: AdminClassSession) {
    setBusy(true);
    setNotice(null);
    try {
      const res = await api<{
        meetUrl: string;
        googleEventId: string;
        invitedCount: number;
        missingEmailCount: number;
        autoRecordingEnabled?: boolean;
      }>(`/admin/online-classes/${clsId}/sessions/${session.id}/google-meet`, {
        method: 'POST',
      });
      const recNote = res.autoRecordingEnabled
        ? ' Đã bật tự động ghi hình Meet.'
        : ' (Hãy bấm nút Ghi lại khi vào phòng Meet nếu tài khoản chưa hỗ trợ tự ghi).';
      const warn =
        res.missingEmailCount > 0
          ? ` Lưu ý: có ${res.missingEmailCount} học sinh chưa cập nhật email trong hồ sơ.`
          : '';
      setNotice({
        kind: 'success',
        text: `Đã tạo/đồng bộ Google Meet cho "${session.title}" và gửi lời mời đến ${res.invitedCount} email.${recNote}${warn}`,
      });
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Tạo/đồng bộ Google Meet thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleGoogleDriveSync(
    clsId: string,
    session: AdminClassSession,
    manualDriveLinkOrId?: string,
  ) {
    setBusy(true);
    setNotice(null);
    try {
      const res = await api<{
        fileId: string;
        fileName: string;
        previewUrl: string;
        grantedEmailsCount: number;
        missingEmailCount: number;
      }>(`/admin/online-classes/${clsId}/sessions/${session.id}/google-sync-recording`, {
        method: 'POST',
        body: JSON.stringify(
          manualDriveLinkOrId?.trim() ? { driveLinkOrId: manualDriveLinkOrId.trim() } : {},
        ),
      });
      const warn =
        res.missingEmailCount > 0
          ? ` Lưu ý: có ${res.missingEmailCount} học sinh chưa có email.`
          : '';
      setDriveSyncId(null);
      setDriveLinkDraft('');
      setNotice({
        kind: 'success',
        text: `Đã đồng bộ video Drive${res.fileName ? ` "${res.fileName}"` : ''}, khóa tải xuống và cấp quyền xem cho ${res.grantedEmailsCount} email học sinh.${warn}`,
      });
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Đồng bộ video từ Google Drive thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleEndSessionNow(clsId: string, session: AdminClassSession) {
    if (!window.confirm(`Xác nhận kết thúc ngay buổi học "${session.title}"?`)) return;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/online-classes/${clsId}/sessions/${session.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ endNow: true }),
      });
      setNotice({ kind: 'success', text: `Đã kết thúc buổi học "${session.title}".` });
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Kết thúc buổi học thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  const totalSessions = allItems.reduce((sum, c) => sum + c.sessions.length, 0);
  const totalMembers = allItems.reduce((sum, c) => sum + (c.memberCount ?? 0), 0);
  const totalAssignedContests = allItems.reduce((sum, c) => sum + c.contests.length, 0);

  const availableContests = (contestsQuery.data?.items ?? []).filter(
    (ct) => !ct.onlineClassId && !selectedClass?.contests.some((assigned) => assigned.id === ct.id),
  );

  const filteredMembers = (membersQuery.data?.items ?? []).filter((m) => {
    if (!memberSearch.trim()) return true;
    const q = memberSearch.trim().toLowerCase();
    return (
      m.fullName.toLowerCase().includes(q) ||
      m.username.toLowerCase().includes(q) ||
      m.className.toLowerCase().includes(q)
    );
  });

  return (
    <div className="admin-section">
      {notice && (
        <div
          role="alert"
          className={`admin-notice ${notice.kind === 'success' ? 'admin-notice-success' : 'admin-notice-error'}`}
        >
          {notice.text}
        </div>
      )}

      {isSuperAdmin && (
        <div className="admin-stats-grid">
          <div className="admin-stat-card">
            <span>Tổng lớp học</span>
            <strong>{allItems.length}</strong>
          </div>
          <div className="admin-stat-card">
            <span>Học sinh ghi danh</span>
            <strong>{totalMembers}</strong>
          </div>
          <div className="admin-stat-card">
            <span>Lịch học đã tạo</span>
            <strong>{totalSessions}</strong>
          </div>
          <div className="admin-stat-card">
            <span>Kỳ thi đã gán</span>
            <strong>{totalAssignedContests}</strong>
          </div>
        </div>
      )}

      {/* Tích hợp Google Meet & Google Drive (chỉ hiện khung cấu hình cho Quản trị viên) */}
      {isSuperAdmin && (
      <section className="admin-card">
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <strong style={{ fontSize: '0.96rem' }}>
                <Video size={16} aria-hidden="true" style={{ verticalAlign: '-2px' }} /> Tích hợp
                Google Meet &amp; Google Drive
              </strong>
              {googleQuery.isPending ? (
                <span className="admin-tag admin-tag-muted">Đang kiểm tra trạng thái...</span>
              ) : googleQuery.error ? (
                <span className="admin-tag admin-tag-danger">Không kiểm tra được trạng thái Google</span>
              ) : googleQuery.data?.connected ? (
                <span className="admin-tag admin-tag-success">
                  Đã kết nối: {googleQuery.data.email}
                </span>
              ) : googleQuery.data?.configured ? (
                <span className="admin-tag admin-tag-muted">Chưa kết nối tài khoản Google</span>
              ) : (
                <span className="admin-tag admin-tag-muted">
                  Chưa cấu hình kết nối Google trên máy chủ
                </span>
              )}
            </div>
            <div className="admin-sub">
              {googleQuery.isPending
                ? 'Đang kiểm tra kết nối Google Meet và Google Drive...'
                : googleQuery.data?.connected
                  ? 'Tự động hóa đang bật: Tự tạo Google Meet + mời email trước giờ học 30 phút · Tự quét & nhúng video Drive sau khi kết thúc 2 giờ.'
                  : googleQuery.data?.configured
                    ? isSuperAdmin
                      ? 'Kết nối 1 lần tài khoản Gmail hệ thống để bật tự tạo Meet trước 30 phút và tự quét + nhúng video Drive sau 2 giờ.'
                      : 'Liên hệ quản trị viên để kết nối tài khoản Google hệ thống cho tính năng tự tạo Meet và đồng bộ video.'
                    : isSuperAdmin
                      ? `Cần cấu hình mã ứng dụng Google trên máy chủ. Địa chỉ chuyển hướng: ${googleQuery.data?.redirectUri ?? (typeof window !== 'undefined' ? `${window.location.origin}/api/v1/admin/google/callback` : '/api/v1/admin/google/callback')}`
                      : 'Tính năng tự động kết nối Google chưa được quản trị viên kích hoạt.'}
            </div>
          </div>
          {isSuperAdmin && !googleQuery.isPending && !googleQuery.error && (
            <div className="admin-actions-inline">
              {googleQuery.data?.connected ? (
                <button
                  type="button"
                  className="button button-secondary button-small"
                  disabled={busy}
                  onClick={() => void handleDisconnectGoogle()}
                >
                  <Unlink size={14} aria-hidden="true" /> Ngắt kết nối
                </button>
              ) : googleQuery.data?.configured ? (
                <button
                  type="button"
                  className="button button-primary button-small"
                  disabled={busy}
                  onClick={() => void handleConnectGoogle()}
                >
                  <Link2 size={14} aria-hidden="true" /> Kết nối tài khoản Google
                </button>
              ) : (
                <button
                  type="button"
                  className="button button-secondary button-small"
                  onClick={() =>
                    void handleCopyUrl(
                      'google-redirect-uri',
                      googleQuery.data?.redirectUri ??
                        (typeof window !== 'undefined'
                          ? `${window.location.origin}/api/v1/admin/google/callback`
                          : '/api/v1/admin/google/callback'),
                    )
                  }
                >
                  {copiedId === 'google-redirect-uri' ? (
                    <>
                      <Check size={14} aria-hidden="true" /> Đã sao chép địa chỉ
                    </>
                  ) : (
                    <>
                      <Copy size={14} aria-hidden="true" /> Sao chép địa chỉ chuyển hướng
                    </>
                  )}
                </button>
              )}
            </div>
          )}
        </div>
      </section>
      )}

      {/* Collapsible Create / Edit Class Form */}
      {formOpen && (
        <section className="admin-card">
          <div
            className="admin-card-head"
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'flex-start',
              gap: '12px',
            }}
          >
            <div>
              <h2>
                <BookOpen size={18} aria-hidden="true" />{' '}
                {editingId ? 'Chỉnh sửa lớp học trực tuyến' : 'Tạo lớp học trực tuyến'}
              </h2>
              <p>Điền tên lớp, môn học và liên kết phòng học mặc định — thời gian khóa học đã được điền sẵn.</p>
            </div>
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => {
                resetForm();
                setFormOpen(false);
              }}
            >
              <X size={14} aria-hidden="true" /> Đóng
            </button>
          </div>
          <form className="admin-form-grid" onSubmit={(e) => void handleSubmit(e)}>
            <label>
              Tên lớp học *
              <input
                className="admin-input"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="VD: Lớp Văn thầy Bảo"
              />
            </label>
            <label>
              Môn học *
              <input
                className="admin-input"
                required
                value={subjectName}
                onChange={(e) => setSubjectName(e.target.value)}
              />
            </label>
            {(isSuperAdmin || !editingId) && (
              <div className="admin-form-full">
                <div style={{ fontWeight: 600, fontSize: '0.84rem', marginBottom: '6px' }}>
                  Phân công giáo viên giảng dạy (chọn 1 hoặc nhiều)
                </div>
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: '8px',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    border: '1px solid var(--border)',
                    background: 'var(--surface-muted)',
                  }}
                >
                  {(teachersQuery.data?.items ?? []).map((t) => {
                    const checked = selectedTeacherIds.includes(t.id);
                    const lockedSelf = !isSuperAdmin && t.id === user.data?.id;
                    return (
                      <label
                        key={t.id}
                        style={{
                          display: 'inline-flex',
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: '6px',
                          padding: '5px 10px',
                          borderRadius: '6px',
                          border: `1px solid ${checked ? 'var(--primary)' : 'var(--border)'}`,
                          background: checked ? 'var(--soft-blue)' : 'var(--surface)',
                          cursor: lockedSelf ? 'default' : 'pointer',
                          fontSize: '0.84rem',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={lockedSelf}
                          onChange={(e) => {
                            const prevAutoNames = (teachersQuery.data?.items ?? [])
                              .filter((item) => selectedTeacherIds.includes(item.id))
                              .map((item) => item.fullName)
                              .join(', ');
                            const next = e.target.checked
                              ? [...selectedTeacherIds, t.id]
                              : selectedTeacherIds.filter((id) => id !== t.id);
                            setSelectedTeacherIds(next);
                            if (!teacherName.trim() || teacherName.trim() === prevAutoNames) {
                              const names = (teachersQuery.data?.items ?? [])
                                .filter((item) => next.includes(item.id))
                                .map((item) => item.fullName)
                                .join(', ');
                              setTeacherName(names);
                            }
                          }}
                        />
                        <span>
                          <strong>{t.fullName}</strong>{' '}
                          <span className="admin-sub">({t.username})</span>
                        </span>
                      </label>
                    );
                  })}
                  {!(teachersQuery.data?.items ?? []).length && (
                    <span className="admin-sub">Chưa có tài khoản giáo viên nào.</span>
                  )}
                </div>
              </div>
            )}
            <label>
              Tên giáo viên hiển thị
              <input
                className="admin-input"
                value={teacherName}
                onChange={(e) => setTeacherName(e.target.value)}
                placeholder="Tự điền theo giáo viên đã chọn ở trên"
              />
            </label>
            <label>
              Liên kết phòng học mặc định {googleQuery.data?.connected ? '(tùy chọn)' : '*'}
              <input
                className="admin-input"
                type="url"
                required={!googleQuery.data?.connected}
                value={meetUrl}
                onChange={(e) => setMeetUrl(e.target.value)}
                placeholder={
                  googleQuery.data?.connected
                    ? 'Để trống nếu tạo Meet tự động theo từng buổi'
                    : 'https://meet.google.com/xxx-xxxx-xxx'
                }
              />
            </label>
            <label>
              Ngày khai giảng *
              <input
                className="admin-input"
                type="datetime-local"
                required
                value={startsAt}
                onChange={(e) => setStartsAt(e.target.value)}
              />
            </label>
            <label>
              Ngày kết thúc *
              <input
                className="admin-input"
                type="datetime-local"
                required
                value={endsAt}
                onChange={(e) => setEndsAt(e.target.value)}
              />
            </label>
            <label>
              Phân quyền lớp học
              <select
                className="admin-select"
                value={accessMode}
                onChange={(e) => setAccessMode(e.target.value as 'OPEN_TO_ALLOWED' | 'RESTRICTED')}
              >
                <option value="OPEN_TO_ALLOWED">Tất cả học sinh được cấp quyền</option>
                <option value="RESTRICTED">Chỉ định theo học sinh, khối hoặc lớp</option>
              </select>
            </label>
            {accessMode === 'RESTRICTED' && (
              <>
                <label>
                  Khối được phép (VD: 12 hoặc 11, 12)
                  <input
                    className="admin-input"
                    value={allowedGrades}
                    onChange={(e) => setAllowedGrades(e.target.value)}
                    placeholder="12"
                  />
                </label>
                <label>
                  Lớp được phép (VD: 12A1, 12A2)
                  <input
                    className="admin-input"
                    value={allowedClasses}
                    onChange={(e) => setAllowedClasses(e.target.value)}
                    placeholder="12A1, 12A2"
                  />
                </label>
              </>
            )}
            <label className="admin-form-full">
              Mô tả lớp học
              <textarea
                className="admin-textarea"
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Mục tiêu khóa học, ghi chú cho học sinh..."
              />
            </label>
            <div className="admin-form-full admin-actions-inline">
              <button type="submit" className="button button-primary" disabled={busy}>
                <BookOpen size={16} aria-hidden="true" />{' '}
                {editingId ? 'Lưu thay đổi' : 'Tạo lớp học'}
              </button>
              <button
                type="button"
                className="button button-secondary"
                disabled={busy}
                onClick={() => {
                  resetForm();
                  setFormOpen(false);
                }}
              >
                Hủy
              </button>
            </div>
          </form>
        </section>
      )}

      {/* List-first Classes Table */}
      <section className="admin-card">
        <div
          className="admin-card-head"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '12px',
          }}
        >
          <h2>
            {isSuperAdmin ? 'Danh sách lớp học' : 'Lớp học của tôi'} ({filteredItems.length})
          </h2>
          <div className="admin-actions-inline">
            <input
              className="admin-input"
              style={{ maxWidth: '240px' }}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Tìm tên lớp, môn học, giáo viên..."
            />
            <select
              className="admin-select"
              style={{ maxWidth: '170px' }}
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(e.target.value as 'ALL' | 'LIVE' | 'UPCOMING' | 'ENDED')
              }
            >
              <option value="ALL">Tất cả trạng thái</option>
              <option value="LIVE">Đang diễn ra</option>
              <option value="UPCOMING">Sắp diễn ra</option>
              <option value="ENDED">Đã kết thúc</option>
            </select>
            {!formOpen && (
              <button
                type="button"
                className="button button-primary button-small"
                onClick={openCreateForm}
              >
                <Plus size={15} aria-hidden="true" /> Tạo lớp học mới
              </button>
            )}
          </div>
        </div>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Lớp học</th>
                <th>Quy mô & Nội dung</th>
                <th>Phân quyền</th>
                <th>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {listQuery.isPending && (
                <tr>
                  <td colSpan={4} className="admin-table-empty">
                    Đang tải danh sách lớp học...
                  </td>
                </tr>
              )}
              {listQuery.error && (
                <tr>
                  <td colSpan={4} className="admin-table-empty">
                    Không tải được danh sách lớp học.{' '}
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      onClick={() => void listQuery.refetch()}
                    >
                      Thử lại
                    </button>
                  </td>
                </tr>
              )}
              {filteredItems.map((item) => {
                const isSelected = selectedClass?.id === item.id;
                return (
                  <tr
                    key={item.id}
                    style={isSelected ? { background: 'var(--soft-blue)' } : undefined}
                  >
                    <td>
                      <strong>{item.title}</strong>
                      <div className="admin-sub">
                        {item.subjectName} · {item.teacherName}
                      </div>
                    </td>
                    <td>
                      <div className="admin-actions-inline">
                        <span className="admin-tag admin-tag-muted">
                          <Users size={12} aria-hidden="true" /> {item.memberCount ?? 0} học sinh
                        </span>
                        <span className="admin-tag admin-tag-muted">
                          <Calendar size={12} aria-hidden="true" /> {item.sessions.length} buổi
                        </span>
                        <span className="admin-tag admin-tag-success">
                          <Trophy size={12} aria-hidden="true" /> {item.contests.length} kỳ thi
                        </span>
                      </div>
                    </td>
                    <td>
                      <div className="admin-actions-inline">
                        {!item.published && (
                          <span className="admin-tag admin-tag-danger">Đang ẩn</span>
                        )}
                        <span
                          className={`admin-tag ${item.accessMode === 'RESTRICTED' ? 'admin-tag-danger' : 'admin-tag-muted'}`}
                        >
                          {item.accessMode === 'RESTRICTED'
                            ? 'Giới hạn theo lớp'
                            : 'Mở cho học sinh được phép'}
                        </span>
                      </div>
                    </td>
                    <td>
                      <div className="admin-actions-inline">
                        <button
                          type="button"
                          className={`button button-small ${isSelected ? 'button-primary' : 'button-secondary'}`}
                          onClick={() => {
                            setSelectedClassId(item.id);
                            resetSessionForm();
                          }}
                        >
                          Quản lý lớp
                        </button>
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          disabled={busy}
                          onClick={() => startEdit(item)}
                        >
                          <Pencil size={14} aria-hidden="true" /> Sửa
                        </button>
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          disabled={busy}
                          onClick={() => void handleTogglePublished(item)}
                        >
                          {item.published ? (
                            <>
                              <EyeOff size={14} aria-hidden="true" /> Ẩn
                            </>
                          ) : (
                            <>
                              <Eye size={14} aria-hidden="true" /> Hiện
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          disabled={busy}
                          onClick={() => void handleDelete(item)}
                        >
                          <Trash2 size={14} aria-hidden="true" /> Xóa
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!listQuery.isPending && !listQuery.error && !filteredItems.length && (
                <tr>
                  <td colSpan={4} className="admin-table-empty">
                    {allItems.length > 0 ? (
                      'Không tìm thấy lớp học phù hợp bộ lọc.'
                    ) : (
                      <>
                        Chưa có lớp học nào. Bấm <strong>Tạo lớp học mới</strong> để bắt đầu.
                      </>
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Selected Class Detail Workspace */}
      {selectedClass && (
        <section className="admin-card">
          <div className="admin-card-head">
            <h2>
              Quản lý lớp: {selectedClass.title}{' '}
              <span className="admin-sub" style={{ fontWeight: 400 }}>
                ({selectedClass.subjectName} · {selectedClass.teacherName})
              </span>
            </h2>
            <div className="admin-actions-inline" style={{ marginTop: '12px' }}>
              <button
                type="button"
                className={`button button-small ${detailTab === 'sessions' ? 'button-primary' : 'button-secondary'}`}
                onClick={() => setDetailTab('sessions')}
              >
                <Calendar size={14} aria-hidden="true" /> Lịch học ({selectedClass.sessions.length})
              </button>
              <button
                type="button"
                className={`button button-small ${detailTab === 'members' ? 'button-primary' : 'button-secondary'}`}
                onClick={() => setDetailTab('members')}
              >
                <Users size={14} aria-hidden="true" /> Học sinh ({selectedClass.memberCount ?? 0})
              </button>
              <button
                type="button"
                className={`button button-small ${detailTab === 'contests' ? 'button-primary' : 'button-secondary'}`}
                onClick={() => setDetailTab('contests')}
              >
                <Trophy size={14} aria-hidden="true" /> Kỳ thi ({selectedClass.contests.length})
              </button>
              <button
                type="button"
                className={`button button-small ${detailTab === 'submissions' ? 'button-primary' : 'button-secondary'}`}
                onClick={() => setDetailTab('submissions')}
              >
                <ClipboardCheck size={14} aria-hidden="true" /> Bài làm & Chấm điểm
              </button>
            </div>
          </div>

          {/* TAB 1: LỊCH HỌC (hiện danh sách buổi học trước, khung thêm buổi mở khi cần) */}
          {detailTab === 'sessions' && (
            <div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '10px',
                  marginBottom: '14px',
                }}
              >
                <strong style={{ fontSize: '0.96rem' }}>
                  Danh sách buổi học ({selectedClass.sessions.length})
                </strong>
                <button
                  type="button"
                  className={`button button-small ${sessionFormOpen ? 'button-secondary' : 'button-primary'}`}
                  onClick={() => {
                    if (sessionFormOpen) {
                      resetSessionForm();
                    } else {
                      setEditingSessionId(null);
                      setSessionFormOpen(true);
                    }
                  }}
                >
                  {sessionFormOpen ? (
                    <>
                      <X size={14} aria-hidden="true" /> Đóng khung thêm buổi học
                    </>
                  ) : (
                    <>
                      <Plus size={14} aria-hidden="true" /> Thêm buổi học mới
                    </>
                  )}
                </button>
              </div>

              {sessionFormOpen && (
                <form
                  className="admin-form-grid"
                  style={{
                    marginBottom: '20px',
                    padding: '16px',
                    borderRadius: '10px',
                    border: '1px solid var(--border)',
                    background: 'var(--surface-muted)',
                  }}
                  onSubmit={(e) => void handleSaveSession(e, selectedClass)}
                >
                  <label>
                    {editingSessionId ? 'Sửa tên buổi học *' : 'Tên buổi học *'}
                    <input
                      className="admin-input"
                      required
                      value={sessionTitle}
                      onChange={(e) => setSessionTitle(e.target.value)}
                      placeholder="VD: Buổi 1 — Đọc hiểu văn bản thông tin"
                    />
                  </label>
                  <label>
                    Liên kết phòng học (để trống dùng liên kết mặc định)
                    <input
                      className="admin-input"
                      type="url"
                      value={sessionMeetUrl}
                      onChange={(e) => setSessionMeetUrl(e.target.value)}
                      placeholder={selectedClass.meetUrl}
                    />
                  </label>
                  <div className="admin-form-full">
                    <div className="admin-actions-inline">
                      <span style={{ fontWeight: 600, fontSize: '0.82rem' }}>
                        <Clock3 size={13} aria-hidden="true" /> Chọn nhanh giờ học:
                      </span>
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        onClick={() => applySessionPreset('TONIGHT')}
                      >
                        Tối nay 19:30 – 21:00
                      </button>
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        onClick={() => applySessionPreset('TOMORROW')}
                      >
                        Ngày mai 19:30 – 21:00
                      </button>
                    </div>
                  </div>
                  <label>
                    Giờ bắt đầu *
                    <input
                      className="admin-input"
                      type="datetime-local"
                      required
                      value={sessionStartsAt}
                      onChange={(e) => setSessionStartsAt(e.target.value)}
                    />
                  </label>
                  <label>
                    Giờ kết thúc *
                    <input
                      className="admin-input"
                      type="datetime-local"
                      required
                      value={sessionEndsAt}
                      onChange={(e) => setSessionEndsAt(e.target.value)}
                    />
                  </label>
                  <label className="admin-form-full">
                    Nội dung / Tài liệu buổi học
                    <input
                      className="admin-input"
                      value={sessionDesc}
                      onChange={(e) => setSessionDesc(e.target.value)}
                      placeholder="Ghi chú nội dung buổi học..."
                    />
                  </label>
                  {!editingSessionId && googleQuery.data?.connected && (
                    <label className="admin-form-full admin-check">
                      <input
                        type="checkbox"
                        checked={autoCreateGoogleMeet}
                        onChange={(e) => setAutoCreateGoogleMeet(e.target.checked)}
                      />
                      Tự động tạo phòng Google Meet mới và gửi lời mời đến toàn bộ email học sinh
                      trong lớp (khi để trống ô liên kết phòng học)
                    </label>
                  )}
                  <div className="admin-form-full admin-actions-inline">
                    <button
                      type="submit"
                      className="button button-primary button-small"
                      disabled={busy}
                    >
                      <Video size={14} aria-hidden="true" />{' '}
                      {editingSessionId ? 'Lưu buổi học' : 'Thêm buổi học vào lịch'}
                    </button>
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      onClick={resetSessionForm}
                    >
                      <X size={14} aria-hidden="true" /> Hủy
                    </button>
                  </div>
                </form>
              )}

              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Buổi học</th>
                      <th>Thời gian</th>
                      <th>Trạng thái</th>
                      <th>Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedClass.sessions.map((s) => (
                      <tr key={s.id}>
                        <td>
                          <strong>{s.title}</strong>
                          {s.description && <div className="admin-sub">{s.description}</div>}
                          {youtubeEditId === s.id && (
                            <form
                              className="admin-actions-inline"
                              style={{ marginTop: '8px' }}
                              onSubmit={(e) => {
                                e.preventDefault();
                                void handleSaveSessionYoutube(selectedClass.id, s);
                              }}
                            >
                              <input
                                className="admin-input"
                                type="url"
                                value={youtubeDraft}
                                onChange={(e) => setYoutubeDraft(e.target.value)}
                                placeholder="https://www.youtube.com/watch?v=... hoặc liên kết Google Drive"
                              />
                              <button
                                type="submit"
                                className="button button-primary button-small"
                                disabled={busy}
                              >
                                Lưu
                              </button>
                              <button
                                type="button"
                                className="button button-secondary button-small"
                                onClick={() => setYoutubeEditId(null)}
                              >
                                Hủy
                              </button>
                            </form>
                          )}
                          {driveSyncId === s.id && (
                            <div
                              className="admin-actions-inline"
                              style={{
                                marginTop: '8px',
                                padding: '8px 10px',
                                borderRadius: '8px',
                                background: 'var(--surface-muted)',
                                border: '1px solid var(--border)',
                              }}
                            >
                              <button
                                type="button"
                                className="button button-primary button-small"
                                disabled={busy}
                                onClick={() => void handleGoogleDriveSync(selectedClass.id, s)}
                              >
                                <RefreshCw size={13} aria-hidden="true" /> Tự tìm bản ghi gần giờ
                                học
                              </button>
                              {isSuperAdmin && (
                                <>
                                  <input
                                    className="admin-input"
                                    style={{ maxWidth: '280px' }}
                                    value={driveLinkDraft}
                                    onChange={(e) => setDriveLinkDraft(e.target.value)}
                                    placeholder="Hoặc dán liên kết hoặc mã tệp Google Drive..."
                                  />
                                  <button
                                    type="button"
                                    className="button button-secondary button-small"
                                    disabled={busy || !driveLinkDraft.trim()}
                                    onClick={() =>
                                      void handleGoogleDriveSync(selectedClass.id, s, driveLinkDraft)
                                    }
                                  >
                                    Đồng bộ theo liên kết
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                className="button button-secondary button-small"
                                onClick={() => {
                                  setDriveSyncId(null);
                                  setDriveLinkDraft('');
                                }}
                              >
                                Đóng
                              </button>
                            </div>
                          )}
                        </td>
                        <td>
                          <div>{new Date(s.startsAt).toLocaleString('vi-VN')}</div>
                          <div className="admin-sub">
                            đến {formatSessionEndTime(s.startsAt, s.endsAt)}
                            {s.status === 'ENDED' &&
                              s.actualEndedAt &&
                              Date.parse(s.actualEndedAt) > Date.parse(s.endsAt) + 2 * 60_000 && (
                                <> · thực tế {formatSessionEndTime(s.startsAt, s.actualEndedAt)}</>
                              )}
                          </div>
                        </td>
                        <td>
                          <div className="admin-actions-inline">
                            <span
                              className={`admin-tag ${
                                s.status === 'LIVE' ? 'admin-tag-success' : 'admin-tag-muted'
                              }`}
                            >
                              {s.status === 'LIVE'
                                ? s.isOvertime
                                  ? 'Đang diễn ra (quá giờ)'
                                  : 'Đang diễn ra'
                                : s.status === 'ENDED'
                                  ? 'Đã kết thúc'
                                  : 'Sắp diễn ra'}
                            </span>
                            {s.status === 'LIVE' && s.teacherInMeet && (
                              <span className="admin-tag admin-tag-info">
                                GV đang trong phòng Meet
                              </span>
                            )}
                            {s.googleEventId && (
                              <span className="admin-tag admin-tag-success">Meet đã mời email</span>
                            )}
                            {s.googleDriveFileId ? (
                              <span className="admin-tag admin-tag-success">
                                Video Drive bảo mật
                              </span>
                            ) : (
                              s.youtubeUrl && (
                                <span className="admin-tag admin-tag-success">
                                  Có video xem lại
                                </span>
                              )
                            )}
                            {s.attendanceSyncedAt && (
                              <span className="admin-tag admin-tag-info">
                                Điểm danh: {s.attendancePresentCount ?? 0}/
                                {s.attendanceTotalCount ?? selectedClass.memberCount}
                              </span>
                            )}
                          </div>
                        </td>
                        <td>
                          <div className="admin-actions-inline">
                            {s.status === 'LIVE' && s.isOvertime && (
                              <button
                                type="button"
                                className="button button-secondary button-small"
                                disabled={busy}
                                onClick={() => void handleEndSessionNow(selectedClass.id, s)}
                              >
                                <X size={14} aria-hidden="true" /> Kết thúc buổi học
                              </button>
                            )}
                            <button
                              type="button"
                              className="button button-secondary button-small"
                              disabled={busy}
                              onClick={() =>
                                setAttendanceSession({
                                  classId: selectedClass.id,
                                  sessionId: s.id,
                                  classTitle: selectedClass.title,
                                })
                              }
                            >
                              <ClipboardCheck size={14} aria-hidden="true" /> Điểm danh
                            </button>
                            {googleQuery.data?.connected && (
                              <>
                                <button
                                  type="button"
                                  className="button button-primary button-small"
                                  disabled={busy}
                                  onClick={() => void handleGoogleMeetSync(selectedClass.id, s)}
                                >
                                  <Video size={14} aria-hidden="true" />{' '}
                                  {s.googleEventId ? 'Cập nhật Meet + Email' : 'Tạo Meet + Mời email'}
                                </button>
                                <button
                                  type="button"
                                  className="button button-secondary button-small"
                                  disabled={busy}
                                  onClick={() => {
                                    setYoutubeEditId(null);
                                    setDriveSyncId(driveSyncId === s.id ? null : s.id);
                                    setDriveLinkDraft('');
                                  }}
                                >
                                  <HardDrive size={14} aria-hidden="true" /> Đồng bộ video Drive
                                </button>
                              </>
                            )}
                            <a
                              href={s.meetUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="button button-secondary button-small"
                            >
                              <ExternalLink size={14} aria-hidden="true" /> Phòng học
                            </a>
                            <button
                              type="button"
                              className="button button-secondary button-small"
                              onClick={() => void handleCopyUrl(s.id, s.meetUrl)}
                            >
                              {copiedId === s.id ? (
                                <>
                                  <Check size={14} aria-hidden="true" /> Đã sao chép
                                </>
                              ) : (
                                <>
                                  <Copy size={14} aria-hidden="true" /> Sao chép
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              className="button button-secondary button-small"
                              disabled={busy}
                              onClick={() => startEditSession(s)}
                            >
                              <Pencil size={14} aria-hidden="true" /> Sửa
                            </button>
                            <button
                              type="button"
                              className="button button-secondary button-small"
                              disabled={busy}
                              onClick={() => {
                                setDriveSyncId(null);
                                setYoutubeEditId(s.id);
                                setYoutubeDraft(s.youtubeUrl ?? '');
                              }}
                            >
                              <Youtube size={14} aria-hidden="true" />{' '}
                              {s.youtubeUrl ? 'Sửa liên kết video' : 'Dán liên kết video'}
                            </button>
                            <button
                              type="button"
                              className="button button-secondary button-small"
                              disabled={busy}
                              onClick={() => void handleDeleteSession(selectedClass.id, s)}
                            >
                              <Trash2 size={14} aria-hidden="true" /> Xóa
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {!selectedClass.sessions.length && (
                      <tr>
                        <td colSpan={4} className="admin-table-empty">
                          Chưa có buổi học nào trong lịch của lớp này.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 2: HỌC SINH */}
          {detailTab === 'members' && (
            <div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '12px',
                  marginBottom: '16px',
                }}
              >
                <form
                  className="admin-actions-inline"
                  onSubmit={(e) => void handleAddMember(e, selectedClass)}
                >
                  <select
                    className="admin-select"
                    style={{ maxWidth: '200px' }}
                    value={memberMode}
                    onChange={(e) => {
                      const next = e.target.value as 'username' | 'className' | 'grade';
                      setMemberMode(next);
                      setMemberInput(next === 'grade' ? '12' : '');
                    }}
                  >
                    <option value="username">Thêm theo Tên đăng nhập</option>
                    <option value="className">Thêm cả Lớp (VD: 12A1)</option>
                    <option value="grade">Thêm cả Khối (10/11/12)</option>
                  </select>
                  {memberMode === 'grade' ? (
                    <select
                      className="admin-select"
                      style={{ maxWidth: '160px' }}
                      value={memberInput || '12'}
                      onChange={(e) => setMemberInput(e.target.value)}
                    >
                      <option value="10">Khối 10</option>
                      <option value="11">Khối 11</option>
                      <option value="12">Khối 12</option>
                    </select>
                  ) : (
                    <input
                      className="admin-input"
                      style={{ maxWidth: '240px' }}
                      required
                      value={memberInput}
                      onChange={(e) => setMemberInput(e.target.value)}
                      placeholder={
                        memberMode === 'username' ? 'VD: hocsinh.remy2026' : 'VD: 12A1'
                      }
                    />
                  )}
                  <button type="submit" className="button button-primary button-small" disabled={busy}>
                    <UserPlus size={14} aria-hidden="true" /> Thêm vào lớp
                  </button>
                </form>

                <input
                  className="admin-input"
                  style={{ maxWidth: '220px' }}
                  value={memberSearch}
                  onChange={(e) => setMemberSearch(e.target.value)}
                  placeholder="Lọc học sinh trong lớp..."
                />
              </div>

              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Học sinh</th>
                      <th>Khối / Lớp</th>
                      <th>Quyền làm đề</th>
                      <th>Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {membersQuery.isPending && (
                      <tr>
                        <td colSpan={4} className="admin-table-empty">
                          Đang tải danh sách học sinh...
                        </td>
                      </tr>
                    )}
                    {membersQuery.error && (
                      <tr>
                        <td colSpan={4} className="admin-table-empty">
                          Không tải được danh sách học sinh.{' '}
                          <button
                            type="button"
                            className="button button-secondary button-small"
                            onClick={() => void membersQuery.refetch()}
                          >
                            Thử lại
                          </button>
                        </td>
                      </tr>
                    )}
                    {filteredMembers.map((m) => (
                      <tr key={m.id}>
                        <td>
                          <strong>{m.fullName}</strong>
                          <div className="admin-sub">
                            {m.username}
                            {m.email ? ` · ${m.email}` : ' · Chưa có email'}
                          </div>
                        </td>
                        <td>
                          {m.grade ? `Khối ${m.grade}` : '—'} {m.className ? `· ${m.className}` : ''}
                        </td>
                        <td>
                          <span
                            className={`admin-tag ${m.examAccess ? 'admin-tag-success' : 'admin-tag-info'}`}
                          >
                            {m.examAccess ? 'Toàn hệ thống' : 'Theo lớp này'}
                          </span>
                        </td>
                        <td>
                          <button
                            type="button"
                            className="button button-secondary button-small"
                            disabled={busy}
                            onClick={() => void handleRemoveMember(selectedClass, m)}
                          >
                            <Trash2 size={14} aria-hidden="true" /> Xóa khỏi lớp
                          </button>
                        </td>
                      </tr>
                    ))}
                    {!membersQuery.isPending && !membersQuery.error && !filteredMembers.length && (
                      <tr>
                        <td colSpan={4} className="admin-table-empty">
                          Chưa có học sinh phù hợp trong lớp này.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 3: KỲ THI */}
          {detailTab === 'contests' && (
            <div>
              <div className="admin-actions-inline" style={{ marginBottom: '16px' }}>
                <select
                  className="admin-select"
                  style={{ maxWidth: '380px' }}
                  value={assignContestId}
                  onChange={(e) => setAssignContestId(e.target.value)}
                >
                  <option value="">-- Chọn kỳ thi chưa gán lớp để gán vào lớp này --</option>
                  {availableContests.map((ct) => (
                    <option key={ct.id} value={ct.id}>
                      [{ct.code}] {ct.title}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="button button-primary button-small"
                  disabled={busy || !assignContestId}
                  onClick={() => void handleAssignContest(selectedClass)}
                >
                  <Trophy size={14} aria-hidden="true" /> Gán kỳ thi vào lớp
                </button>
              </div>

              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Mã & Tên kỳ thi</th>
                      <th>Khung giờ</th>
                      <th>Trạng thái</th>
                      <th>Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedClass.contests.map((ct) => (
                      <tr key={ct.id}>
                        <td>
                          <strong>{ct.title}</strong>
                          <div className="admin-sub">Mã: {ct.code}</div>
                        </td>
                        <td>
                          <div>{new Date(ct.startsAt).toLocaleString('vi-VN')}</div>
                          <div className="admin-sub">
                            đến {new Date(ct.endsAt).toLocaleString('vi-VN')}
                          </div>
                        </td>
                        <td>
                          <span
                            className={`admin-tag ${
                              ct.status === 'RUNNING' ? 'admin-tag-success' : 'admin-tag-muted'
                            }`}
                          >
                            {ct.status === 'RUNNING'
                              ? 'Đang diễn ra'
                              : ct.status === 'ENDED'
                                ? 'Đã kết thúc'
                                : 'Sắp diễn ra'}
                          </span>
                        </td>
                        <td>
                          <button
                            type="button"
                            className="button button-secondary button-small"
                            disabled={busy}
                            onClick={() => void handleUnassignContest(selectedClass, ct)}
                          >
                            <Trash2 size={14} aria-hidden="true" /> Gỡ khỏi lớp
                          </button>
                        </td>
                      </tr>
                    ))}
                    {!selectedClass.contests.length && (
                      <tr>
                        <td colSpan={4} className="admin-table-empty">
                          Chưa có kỳ thi nào được gán cho lớp này.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 4: BÀI LÀM & CHẤM ĐIỂM */}
          {detailTab === 'submissions' && (
            <div>
              {submissionsQuery.data?.stats && (
                <div className="admin-stats-grid" style={{ marginBottom: '16px' }}>
                  <div className="admin-stat-card">
                    <span>Tổng lượt làm bài</span>
                    <strong>{submissionsQuery.data.stats.totalAttempts}</strong>
                  </div>
                  <div className="admin-stat-card">
                    <span>Đã nộp bài</span>
                    <strong>{submissionsQuery.data.stats.submittedCount}</strong>
                  </div>
                  <div className="admin-stat-card">
                    <span>Điểm trung bình</span>
                    <strong>
                      {submissionsQuery.data.stats.averageScore !== null
                        ? submissionsQuery.data.stats.averageScore
                        : '—'}
                    </strong>
                  </div>
                </div>
              )}

              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Học sinh</th>
                      <th>Kỳ thi / Đề thi</th>
                      <th>Trạng thái</th>
                      <th>Điểm số</th>
                      <th>Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {submissionsQuery.isPending && (
                      <tr>
                        <td colSpan={5} className="admin-table-empty">
                          Đang tải danh sách bài làm...
                        </td>
                      </tr>
                    )}
                    {submissionsQuery.error && (
                      <tr>
                        <td colSpan={5} className="admin-table-empty">
                          Không tải được danh sách bài làm.{' '}
                          <button
                            type="button"
                            className="button button-secondary button-small"
                            onClick={() => void submissionsQuery.refetch()}
                          >
                            Thử lại
                          </button>
                        </td>
                      </tr>
                    )}
                    {submissionsQuery.data?.items.map((sub) => (
                      <tr key={sub.attemptId}>
                        <td>
                          <strong>{sub.fullName}</strong>
                          <div className="admin-sub">
                            {sub.username} {sub.className ? `· ${sub.className}` : ''}
                          </div>
                        </td>
                        <td>
                          <strong>{sub.contestTitle}</strong>
                          <div className="admin-sub">{sub.examTitle}</div>
                        </td>
                        <td>
                          <div className="admin-actions-inline">
                            <span
                              className={`admin-tag ${
                                sub.status === 'SUBMITTED' ? 'admin-tag-success' : 'admin-tag-muted'
                              }`}
                            >
                              {sub.status === 'SUBMITTED'
                                ? 'Đã nộp'
                                : sub.status === 'EXPIRED'
                                  ? 'Đã hết giờ'
                                  : 'Đang làm'}
                            </span>
                            {sub.pendingManual && (
                              <span className="admin-tag admin-tag-danger">Chờ chấm tự luận</span>
                            )}
                          </div>
                        </td>
                        <td>
                          <strong>
                            {sub.score !== null ? `${sub.score} / ${sub.maxPoints}` : '—'}
                          </strong>
                          {sub.submittedAt && (
                            <div className="admin-sub">
                              {new Date(sub.submittedAt).toLocaleString('vi-VN')}
                            </div>
                          )}
                        </td>
                        <td>
                          {sub.status !== 'IN_PROGRESS' && (
                            <button
                              type="button"
                              className={`button button-small ${
                                sub.pendingManual ? 'button-primary' : 'button-secondary'
                              }`}
                              onClick={() => setGradingAttemptId(sub.attemptId)}
                            >
                              <FileCheck2 size={14} aria-hidden="true" />{' '}
                              {sub.pendingManual ? 'Chấm tự luận' : 'Xem / Sửa điểm'}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                    {!submissionsQuery.isPending &&
                      !submissionsQuery.error &&
                      !submissionsQuery.data?.items.length && (
                        <tr>
                          <td colSpan={5} className="admin-table-empty">
                            Chưa có bài làm nào từ các kỳ thi được gán cho lớp này.
                          </td>
                        </tr>
                      )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      )}

      <EssayGradingModal
        attemptId={gradingAttemptId}
        onClose={() => setGradingAttemptId(null)}
        onGraded={() => {
          setNotice({ kind: 'success', text: 'Đã lưu điểm chấm tự luận thành công.' });
          refresh();
        }}
      />
      <SessionAttendanceModal
        classId={attendanceSession?.classId ?? null}
        sessionId={attendanceSession?.sessionId ?? null}
        classTitle={attendanceSession?.classTitle ?? ''}
        googleConnected={Boolean(googleQuery.data?.connected)}
        onClose={() => setAttendanceSession(null)}
        onSynced={() => {
          refresh();
        }}
      />
    </div>
  );
}
