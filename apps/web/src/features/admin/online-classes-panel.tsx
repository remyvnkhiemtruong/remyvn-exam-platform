'use client';

import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Video,
  Youtube,
  Trash2,
  PlusCircle,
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
} from 'lucide-react';
import { api } from '@/lib/api';

type AdminClassSession = {
  id: string;
  title: string;
  description: string;
  startsAt: string;
  endsAt: string;
  meetUrl: string;
  youtubeUrl: string | null;
  status: 'UPCOMING' | 'LIVE' | 'ENDED';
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

type AdminOnlineClass = {
  id: string;
  title: string;
  subjectName: string;
  teacherName: string;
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
  maxPoints: number;
  startedAt: string;
  submittedAt: string | null;
  elapsedSeconds: number;
};

type ContestOption = {
  id: string;
  code: string;
  title: string;
  startsAt: string;
  endsAt: string;
};

function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function OnlineClassesPanel() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Filters & selected class detail
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'LIVE' | 'UPCOMING' | 'ENDED'>('ALL');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [selectedClassId, setSelectedClassId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<'sessions' | 'members' | 'contests' | 'submissions'>(
    'sessions',
  );

  // Inline YouTube editor for sessions
  const [youtubeEditId, setYoutubeEditId] = useState<string | null>(null);
  const [youtubeDraft, setYoutubeDraft] = useState('');

  // Create / Edit Class form state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [subjectName, setSubjectName] = useState('Ngữ văn');
  const [teacherName, setTeacherName] = useState('');
  const [description, setDescription] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [meetUrl, setMeetUrl] = useState('');
  const [accessMode, setAccessMode] = useState<'OPEN_TO_ALLOWED' | 'RESTRICTED'>('OPEN_TO_ALLOWED');
  const [allowedGrades, setAllowedGrades] = useState('');
  const [allowedClasses, setAllowedClasses] = useState('');

  // Add Session form state
  const [sessionTitle, setSessionTitle] = useState('');
  const [sessionStartsAt, setSessionStartsAt] = useState('');
  const [sessionEndsAt, setSessionEndsAt] = useState('');
  const [sessionMeetUrl, setSessionMeetUrl] = useState('');
  const [sessionDesc, setSessionDesc] = useState('');

  // Add Member form state
  const [memberMode, setMemberMode] = useState<'username' | 'className' | 'grade'>('username');
  const [memberInput, setMemberInput] = useState('');

  // Assign Contest state
  const [assignContestId, setAssignContestId] = useState('');

  const listQuery = useQuery({
    queryKey: ['admin-online-classes'],
    queryFn: () => api<{ items: AdminOnlineClass[] }>('/admin/online-classes'),
  });

  const contestsQuery = useQuery({
    queryKey: ['admin-contests-for-class'],
    queryFn: () => api<{ items: ContestOption[] }>('/admin/contests'),
  });

  const allItems = listQuery.data?.items ?? [];
  const selectedClass = allItems.find((c) => c.id === selectedClassId) ?? allItems[0] ?? null;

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
    setTeacherName('');
    setDescription('');
    setStartsAt('');
    setEndsAt('');
    setMeetUrl('');
    setAccessMode('OPEN_TO_ALLOWED');
    setAllowedGrades('');
    setAllowedClasses('');
  }

  function startEdit(item: AdminOnlineClass) {
    setEditingId(item.id);
    setTitle(item.title);
    setSubjectName(item.subjectName);
    setTeacherName(item.teacherName);
    setDescription(item.description);
    setStartsAt(toLocalInput(item.startsAt));
    setEndsAt(toLocalInput(item.endsAt));
    setMeetUrl(item.meetUrl);
    setAccessMode(item.accessMode);
    setAllowedGrades(item.allowedGrades.join(', '));
    setAllowedClasses(item.allowedClasses.join(', '));
    window.scrollTo({ top: 0, behavior: 'smooth' });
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
      const grades = allowedGrades
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => n >= 10 && n <= 12);
      const classes = allowedClasses
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);

      const payload = {
        title: title.trim(),
        subjectName: subjectName.trim(),
        teacherName: teacherName.trim(),
        description: description.trim(),
        startsAt: new Date(startsAt).toISOString(),
        endsAt: new Date(endsAt).toISOString(),
        meetUrl: meetUrl.trim(),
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
        await api('/admin/online-classes', {
          method: 'POST',
          body: JSON.stringify({ ...payload, published: true }),
        });
        setNotice({ kind: 'success', text: `Đã tạo lớp học online "${payload.title}".` });
      }
      resetForm();
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Lưu lớp học online thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleAddSession(e: FormEvent, cls: AdminOnlineClass) {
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
      await api(`/admin/online-classes/${cls.id}/sessions`, {
        method: 'POST',
        body: JSON.stringify({
          title: sessionTitle.trim(),
          description: sessionDesc.trim(),
          startsAt: new Date(sessionStartsAt).toISOString(),
          endsAt: new Date(sessionEndsAt).toISOString(),
          meetUrl: (sessionMeetUrl.trim() || cls.meetUrl).trim(),
        }),
      });
      setSessionTitle('');
      setSessionStartsAt('');
      setSessionEndsAt('');
      setSessionMeetUrl('');
      setSessionDesc('');
      setNotice({ kind: 'success', text: `Đã thêm buổi học vào "${cls.title}".` });
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Thêm buổi học thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleAddMember(e: FormEvent, cls: AdminOnlineClass) {
    e.preventDefault();
    if (!memberInput.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const payload =
        memberMode === 'username'
          ? { username: memberInput.trim() }
          : memberMode === 'className'
            ? { className: memberInput.trim() }
            : { grade: Number(memberInput.trim()) };
      const res = await api<{ addedCount: number; matchedCount: number }>(
        `/admin/online-classes/${cls.id}/members`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      );
      setMemberInput('');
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
    setBusy(true);
    setNotice(null);
    try {
      const url = youtubeDraft.trim() || null;
      await api(`/admin/online-classes/${clsId}/sessions/${session.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ youtubeUrl: url }),
      });
      setYoutubeEditId(null);
      setYoutubeDraft('');
      setNotice({
        kind: 'success',
        text: url
          ? `Đã lưu link YouTube cho "${session.title}".`
          : `Đã gỡ link YouTube cho "${session.title}".`,
      });
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Cập nhật link YouTube thất bại.',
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
      if (editingId === item.id) resetForm();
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
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      setNotice({ kind: 'error', text: 'Không sao chép được link Google Meet.' });
    }
  }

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

  const totalSessions = allItems.reduce((sum, c) => sum + c.sessions.length, 0);
  const totalMembers = allItems.reduce((sum, c) => sum + (c.memberCount ?? 0), 0);
  const totalAssignedContests = allItems.reduce((sum, c) => sum + c.contests.length, 0);

  const availableContests = (contestsQuery.data?.items ?? []).filter(
    (ct) => !selectedClass?.contests.some((assigned) => assigned.id === ct.id),
  );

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

      <section className="admin-card">
        <div className="admin-card-head">
          <h2>
            <PlusCircle size={18} aria-hidden="true" />{' '}
            {editingId ? 'Chỉnh sửa lớp học online' : 'Tạo lớp học online mới'}
          </h2>
          <p>
            Quản lý toàn diện lớp học: lịch học Google Meet/YouTube, danh sách học sinh, kỳ thi gán
            cho lớp và theo dõi bài làm / điểm số.
          </p>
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
          <label>
            Giảng viên *
            <input
              className="admin-input"
              required
              value={teacherName}
              onChange={(e) => setTeacherName(e.target.value)}
              placeholder="VD: ThS. Lê Nguyễn Thế Bảo"
            />
          </label>
          <label>
            Link Google Meet mặc định (https://) *
            <input
              className="admin-input"
              type="url"
              required
              value={meetUrl}
              onChange={(e) => setMeetUrl(e.target.value)}
              placeholder="https://meet.google.com/xxx-xxxx-xxx"
            />
          </label>
          <label>
            Ngày khai giảng / Bắt đầu *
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
              <option value="RESTRICTED">Chỉ học sinh trong lớp / Khối-Lớp được phép</option>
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
              placeholder="Mục tiêu khóa học, giáo trình, lưu ý cho học sinh..."
            />
          </label>
          <div className="admin-form-full admin-actions-inline">
            <button type="submit" className="button button-primary" disabled={busy}>
              <BookOpen size={16} aria-hidden="true" />{' '}
              {editingId ? 'Lưu thay đổi lớp học' : 'Tạo lớp học online'}
            </button>
            {editingId && (
              <button
                type="button"
                className="button button-secondary"
                disabled={busy}
                onClick={resetForm}
              >
                <X size={16} aria-hidden="true" /> Hủy chỉnh sửa
              </button>
            )}
          </div>
        </form>
      </section>

      <section className="admin-card">
        <div className="admin-card-head">
          <h2>Danh sách lớp học online ({filteredItems.length})</h2>
          <div className="admin-actions-inline" style={{ marginTop: '12px' }}>
            <input
              className="admin-input"
              style={{ maxWidth: '280px' }}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Tìm tên lớp, môn học, giảng viên..."
            />
            <select
              className="admin-select"
              style={{ maxWidth: '180px' }}
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(e.target.value as 'ALL' | 'LIVE' | 'UPCOMING' | 'ENDED')
              }
            >
              <option value="ALL">Tất cả trạng thái</option>
              <option value="LIVE">Đang học (LIVE)</option>
              <option value="UPCOMING">Sắp diễn ra</option>
              <option value="ENDED">Đã kết thúc</option>
            </select>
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
                    style={isSelected ? { background: 'var(--surface-subtle, #f8fafc)' } : undefined}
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
                          <Users size={12} aria-hidden="true" /> {item.memberCount ?? 0} HS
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
                          {item.accessMode === 'RESTRICTED' ? 'Riêng tư theo lớp' : 'Mở cho HS được phép'}
                        </span>
                      </div>
                    </td>
                    <td>
                      <div className="admin-actions-inline">
                        <button
                          type="button"
                          className={`button button-small ${isSelected ? 'button-primary' : 'button-secondary'}`}
                          onClick={() => setSelectedClassId(item.id)}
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
                    Chưa có lớp học online phù hợp.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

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
                <ClipboardCheck size={14} aria-hidden="true" /> Bài làm & Điểm số
              </button>
            </div>
          </div>

          {/* TAB 1: LỊCH HỌC */}
          {detailTab === 'sessions' && (
            <div>
              <form
                className="admin-form-grid"
                style={{ marginBottom: '20px' }}
                onSubmit={(e) => void handleAddSession(e, selectedClass)}
              >
                <label>
                  Tên buổi học *
                  <input
                    className="admin-input"
                    required
                    value={sessionTitle}
                    onChange={(e) => setSessionTitle(e.target.value)}
                    placeholder="VD: Buổi 1 — Đọc hiểu văn bản thông tin"
                  />
                </label>
                <label>
                  Link Google Meet (để trống dùng link mặc định)
                  <input
                    className="admin-input"
                    type="url"
                    value={sessionMeetUrl}
                    onChange={(e) => setSessionMeetUrl(e.target.value)}
                    placeholder={selectedClass.meetUrl}
                  />
                </label>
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
                <div className="admin-form-full">
                  <button type="submit" className="button button-primary button-small" disabled={busy}>
                    <Video size={14} aria-hidden="true" /> Thêm buổi học vào lịch
                  </button>
                </div>
              </form>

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
                            <div className="admin-actions-inline" style={{ marginTop: '8px' }}>
                              <input
                                className="admin-input"
                                type="url"
                                value={youtubeDraft}
                                onChange={(e) => setYoutubeDraft(e.target.value)}
                                placeholder="https://www.youtube.com/watch?v=..."
                              />
                              <button
                                type="button"
                                className="button button-primary button-small"
                                disabled={busy}
                                onClick={() => void handleSaveSessionYoutube(selectedClass.id, s)}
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
                            </div>
                          )}
                        </td>
                        <td>
                          <div>{new Date(s.startsAt).toLocaleString('vi-VN')}</div>
                          <div className="admin-sub">
                            đến{' '}
                            {new Date(s.endsAt).toLocaleTimeString('vi-VN', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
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
                                ? 'Đang học'
                                : s.status === 'ENDED'
                                  ? 'Đã kết thúc'
                                  : 'Sắp diễn ra'}
                            </span>
                            {s.youtubeUrl && (
                              <span className="admin-tag admin-tag-success">Có YouTube</span>
                            )}
                          </div>
                        </td>
                        <td>
                          <div className="admin-actions-inline">
                            <a
                              href={s.meetUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="button button-secondary button-small"
                            >
                              <ExternalLink size={14} aria-hidden="true" /> Meet
                            </a>
                            <button
                              type="button"
                              className="button button-secondary button-small"
                              onClick={() => void handleCopyUrl(s.id, s.meetUrl)}
                            >
                              {copiedId === s.id ? (
                                <>
                                  <Check size={14} aria-hidden="true" /> Đã chép
                                </>
                              ) : (
                                <>
                                  <Copy size={14} aria-hidden="true" /> Copy
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              className="button button-secondary button-small"
                              disabled={busy}
                              onClick={() => {
                                setYoutubeEditId(s.id);
                                setYoutubeDraft(s.youtubeUrl ?? '');
                              }}
                            >
                              <Youtube size={14} aria-hidden="true" />{' '}
                              {s.youtubeUrl ? 'Sửa YT' : 'Import YT'}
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
              <form
                className="admin-actions-inline"
                style={{ marginBottom: '16px', flexWrap: 'wrap' }}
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
                    style={{ maxWidth: '180px' }}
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
                    style={{ maxWidth: '280px' }}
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

              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Học sinh</th>
                      <th>Khối / Lớp</th>
                      <th>Quyền thi</th>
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
                    {membersQuery.data?.items.map((m) => (
                      <tr key={m.id}>
                        <td>
                          <strong>{m.fullName}</strong>
                          <div className="admin-sub">{m.username}</div>
                        </td>
                        <td>
                          {m.grade ? `Khối ${m.grade}` : '—'} {m.className ? `· ${m.className}` : ''}
                        </td>
                        <td>
                          <span
                            className={`admin-tag ${m.examAccess ? 'admin-tag-success' : 'admin-tag-muted'}`}
                          >
                            {m.examAccess ? 'Đã mở quyền' : 'Chưa mở'}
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
                    {!membersQuery.isPending && !membersQuery.data?.items.length && (
                      <tr>
                        <td colSpan={4} className="admin-table-empty">
                          Chưa có học sinh nào được thêm trực tiếp vào lớp này.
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
                  <option value="">-- Chọn kỳ thi (VNOJ) để gán cho lớp --</option>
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

          {/* TAB 4: BÀI LÀM & ĐIỂM SỐ */}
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
                      <th>Thời gian nộp</th>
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
                          <span
                            className={`admin-tag ${
                              sub.status === 'SUBMITTED' ? 'admin-tag-success' : 'admin-tag-muted'
                            }`}
                          >
                            {sub.status === 'SUBMITTED'
                              ? 'Đã nộp'
                              : sub.status === 'EXPIRED'
                                ? 'Hết giờ'
                                : 'Đang làm'}
                          </span>
                        </td>
                        <td>
                          <strong>
                            {sub.score !== null ? `${sub.score} / ${sub.maxPoints}` : '—'}
                          </strong>
                        </td>
                        <td>
                          {sub.submittedAt
                            ? new Date(sub.submittedAt).toLocaleString('vi-VN')
                            : 'Chưa nộp'}
                        </td>
                      </tr>
                    ))}
                    {!submissionsQuery.isPending && !submissionsQuery.data?.items.length && (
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
    </div>
  );
}
