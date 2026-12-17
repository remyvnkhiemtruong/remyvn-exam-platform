import type { ExamType, QuestionKind, ScoringRule, Subject } from '../../types/src/index.ts';
export { examBlueprints, getExamBlueprint } from './blueprints.ts';
export type { ExamBlueprint, ExamSectionBlueprint } from './blueprints.ts';
export {
  ESSAY_PARAGRAPH_RUBRIC,
  getEssayRubricBand,
  buildRubricComment,
} from './essay-rubric.ts';
export type {
  EssayRubricCriterion,
  EssayRubricDefinition,
  EssayRubricLevel,
} from './essay-rubric.ts';

function makeSubjects(
  rows: [string, string, number, number, number, string][],
): Subject[] {
  return rows.map(([slug, name, minutes, questionCount, maxPoints, icon]) => ({
    slug,
    name,
    minutes,
    questionCount,
    maxPoints,
    icon,
  }));
}

export const subjects: Subject[] = makeSubjects([
  ['toan', 'Toán', 90, 25, 150, 'Sigma'],
  ['ngu-van', 'Ngữ văn', 90, 21, 150, 'BookOpen'],
  ['tieng-anh', 'Tiếng Anh', 60, 25, 150, 'Languages'],
  ['vat-li', 'Vật lí', 60, 25, 150, 'Atom'],
  ['hoa-hoc', 'Hóa học', 60, 25, 150, 'FlaskConical'],
  ['sinh-hoc', 'Sinh học', 60, 25, 150, 'Dna'],
  ['lich-su', 'Lịch sử', 60, 25, 150, 'Landmark'],
  ['dia-li', 'Địa lí', 60, 25, 150, 'Globe'],
]);

export const vactSubjects: Subject[] = makeSubjects([
  ['vact-tong-hop', 'Tổng hợp V-ACT (Ngôn ngữ · Toán · Tư duy khoa học)', 150, 120, 1200, 'Compass'],
]);

export const hscaSubjects: Subject[] = makeSubjects([
  ['hsca-toan', 'Toán học', 90, 40, 10, 'Sigma'],
  ['hsca-vat-li', 'Vật lí', 90, 40, 10, 'Atom'],
  ['hsca-hoa-hoc', 'Hóa học', 90, 40, 10, 'FlaskConical'],
  ['hsca-sinh-hoc', 'Sinh học', 90, 40, 10, 'Dna'],
  ['hsca-ngu-van', 'Ngữ văn', 90, 22, 10, 'BookOpen'],
  ['hsca-tieng-anh', 'Tiếng Anh', 180, 60, 10, 'Languages'],
]);

export const thptSubjects: Subject[] = makeSubjects([
  ['thpt-toan', 'Toán', 90, 22, 10, 'Sigma'],
  ['thpt-vat-li', 'Vật lí', 50, 28, 10, 'Atom'],
  ['thpt-hoa-hoc', 'Hóa học', 50, 28, 10, 'FlaskConical'],
  ['thpt-sinh-hoc', 'Sinh học', 50, 28, 10, 'Dna'],
  ['thpt-lich-su', 'Lịch sử', 50, 28, 10, 'Landmark'],
  ['thpt-dia-li', 'Địa lí', 50, 28, 10, 'Globe'],
  ['thpt-tieng-anh', 'Tiếng Anh', 50, 40, 10, 'Languages'],
  ['thpt-ngu-van', 'Ngữ văn', 120, 2, 10, 'BookOpen'],
]);

export const hsaSubjects: Subject[] = makeSubjects([
  ['hsa-tong-hop', 'Tổng hợp HSA (Toán · Ngôn ngữ · Tự chọn)', 195, 150, 150, 'Compass'],
]);

export const qdaSubjects: Subject[] = makeSubjects([
  ['qda-tong-hop', 'Tổng hợp QDA (Toán · Ngôn ngữ · Tự chọn)', 195, 150, 150, 'Compass'],
]);

export const vsatScoring: ScoringRule = {
  id: 'vsat-raw-2026-v1',
  trueFalse: [0, 1, 2, 3, 6],
  matchingItem: 1.5,
  singleChoice: 6,
  shortAnswer: 6,
  essay: 30,
};

export const vactScoring: ScoringRule = {
  id: 'vact-2026-v1',
  trueFalse: [0, 2.5, 5, 7.5, 10],
  matchingItem: 2.5,
  singleChoice: 10,
  shortAnswer: 10,
  essay: 0,
};

export const hscaScoring: ScoringRule = {
  id: 'hsca-2026-v1',
  trueFalse: [0, 0.05, 0.1, 0.15, 0.25],
  matchingItem: 0.0625,
  singleChoice: 0.25,
  shortAnswer: 0.25,
  essay: 3,
};

export const thptMathScoring: ScoringRule = {
  id: 'thpt-math-2026-v1',
  trueFalse: [0, 0.1, 0.25, 0.5, 1],
  matchingItem: 0.25,
  singleChoice: 0.25,
  shortAnswer: 0.5,
  essay: 0,
};

export const thptScienceScoring: ScoringRule = {
  id: 'thpt-science-2026-v1',
  trueFalse: [0, 0.1, 0.25, 0.5, 1],
  matchingItem: 0.25,
  singleChoice: 0.25,
  shortAnswer: 0.25,
  essay: 0,
};

export const thptChoiceScoring: ScoringRule = {
  id: 'thpt-choice-2026-v1',
  trueFalse: [0, 0.1, 0.25, 0.5, 1],
  matchingItem: 0.25,
  singleChoice: 0.25,
  shortAnswer: 0.25,
  essay: 5,
};

export const sectionedScoring: ScoringRule = {
  id: 'sectioned-raw-one-point-v1',
  trueFalse: [0, 0.25, 0.5, 0.75, 1],
  matchingItem: 0.25,
  singleChoice: 1,
  shortAnswer: 1,
  essay: 0,
};

export function getScoringRuleForExam(typeCode: string, subjectSlug?: string): ScoringRule {
  const code = typeCode.toUpperCase();
  if (code === 'HSA' || code === 'QDA') return sectionedScoring;
  if (code === 'VACT') return vactScoring;
  if (code === 'HSCA') return hscaScoring;
  if (code === 'THPT') {
    if (subjectSlug === 'thpt-toan') return thptMathScoring;
    if (subjectSlug === 'thpt-tieng-anh' || subjectSlug === 'thpt-ngu-van') return thptChoiceScoring;
    return thptScienceScoring;
  }
  return vsatScoring;
}

export const registry: ExamType[] = [
  {
    code: 'VSAT',
    slug: 'vsat',
    name: 'V-SAT',
    fullName: 'Đánh giá đầu vào đại học trên máy tính',
    description:
      '8 môn thi độc lập theo cấu trúc 4 phần (Đúng/Sai, Trắc nghiệm, Ghép cặp, Trả lời ngắn), thang 150 điểm.',
    status: 'ACTIVE',
    structureVersion: '2026-reference-v1',
    uiVersion: '2027-reference-v1',
    subjects,
    modes: ['PRACTICE', 'SIMULATION'],
    navigation: 'CONTINUOUS_SCROLL',
    timing: 'SERVER_DEADLINE',
    scoringRuleId: vsatScoring.id,
  },
  {
    code: 'VACT',
    slug: 'vact',
    name: 'V-ACT',
    fullName: 'Đánh giá năng lực ĐHQG TP.HCM',
    description:
      'Bài thi tổng hợp 120 câu trong 150 phút gồm Sử dụng ngôn ngữ (60), Toán học (30) và Tư duy khoa học (30), thang 1.200 điểm.',
    status: 'ACTIVE',
    structureVersion: '2026-reference-v1',
    uiVersion: '2026-reference-v1',
    subjects: vactSubjects,
    modes: ['PRACTICE', 'SIMULATION'],
    navigation: 'CONTINUOUS_SCROLL',
    timing: 'SERVER_DEADLINE',
    scoringRuleId: vactScoring.id,
  },
  {
    code: 'HSCA',
    slug: 'hsca',
    name: 'H-SCA',
    fullName: 'Đánh giá năng lực chuyên biệt ĐHSP TP.HCM',
    description:
      '6 môn thi độc lập trên máy tính (90 phút, thang 10 điểm) gồm trắc nghiệm, khai thác dữ liệu tổng hợp và điền đáp số.',
    status: 'ACTIVE',
    structureVersion: '2026-reference-v1',
    uiVersion: '2026-reference-v1',
    subjects: hscaSubjects,
    modes: ['PRACTICE', 'SIMULATION'],
    navigation: 'CONTINUOUS_SCROLL',
    timing: 'SERVER_DEADLINE',
    scoringRuleId: hscaScoring.id,
  },
  {
    code: 'THPT',
    slug: 'thpt',
    name: 'THPT',
    fullName: 'Thi tốt nghiệp trung học phổ thông',
    description:
      'Đề thi chuẩn GDPT 2018 gồm 3 phần: Trắc nghiệm 4 lựa chọn, Đúng/Sai 4 ý (0,1–0,25–0,5–1,0 điểm) và Trả lời ngắn, thang 10 điểm.',
    status: 'ACTIVE',
    structureVersion: '2026-reference-v1',
    uiVersion: '2026-reference-v1',
    subjects: thptSubjects,
    modes: ['PRACTICE', 'SIMULATION'],
    navigation: 'CONTINUOUS_SCROLL',
    timing: 'SERVER_DEADLINE',
    scoringRuleId: thptMathScoring.id,
  },
  {
    code: 'HSA',
    slug: 'hsa',
    name: 'HSA',
    fullName: 'Đánh giá năng lực ĐHQG Hà Nội',
    description: 'Bài thi 3 phần theo thứ tự: Toán học, Ngôn ngữ - Văn học và phần tự chọn Khoa học/Tiếng Anh.',
    status: 'ACTIVE',
    structureVersion: '2026-reference-v1',
    uiVersion: '2025-screenshot-v1',
    subjects: hsaSubjects,
    modes: ['PRACTICE', 'SIMULATION'],
    navigation: 'SEQUENTIAL_SECTIONS',
    timing: 'SERVER_SECTION_DEADLINES',
    scoringRuleId: 'sectioned-raw-one-point-v1',
  },
  {
    code: 'QDA',
    slug: 'qda',
    name: 'QDA',
    fullName: 'Đánh giá năng lực tuyển sinh khối Quân đội',
    description: 'Bài thi 3 phần theo thứ tự: Toán học, Ngôn ngữ và phần tự chọn Khoa học tự nhiên/Xã hội.',
    status: 'ACTIVE',
    structureVersion: '2026-reference-v1',
    uiVersion: '2025-screenshot-v1',
    subjects: qdaSubjects,
    modes: ['PRACTICE', 'SIMULATION'],
    navigation: 'SEQUENTIAL_SECTIONS',
    timing: 'SERVER_SECTION_DEADLINES',
    scoringRuleId: 'sectioned-raw-one-point-v1',
  },
];

export function getExamType(code: string) {
  return registry.find((e) => e.code === code.toUpperCase() || e.slug === code.toLowerCase());
}

export const EXAM_TYPE_LABELS: Record<string, string> = {
  VSAT: 'V-SAT',
  VACT: 'V-ACT',
  HSCA: 'H-SCA',
  THPT: 'THPT',
  HSA: 'HSA',
  QDA: 'QDA',
};

export function formatExamCode(code?: string | null): string {
  if (!code) return 'V-SAT';
  return EXAM_TYPE_LABELS[code.toUpperCase()] ?? code.toUpperCase();
}

export const DIFFICULTY_LABELS: Record<string, string> = {
  BASIC: 'Cơ bản',
  STANDARD: 'Tiêu chuẩn',
  MEDIUM: 'Tiêu chuẩn',
  ADVANCED: 'Nâng cao',
};

export const EXAM_KIND_LABELS: Record<string, string> = {
  PRACTICE: 'Đề luyện tập',
  MOCK: 'Đề thi thử',
  ILLUSTRATION: 'Đề minh họa',
  INTERNAL: 'Đề nội bộ',
  OFFICIAL: 'Đề chính thức',
};

export const QUESTION_KIND_LABELS: Record<QuestionKind, string> = {
  TRUE_FALSE: 'Đúng / Sai (4 ý)',
  SINGLE_CHOICE: 'Trắc nghiệm 4 lựa chọn',
  MATCHING: 'Ghép cặp',
  SHORT_ANSWER: 'Trả lời ngắn',
  ESSAY: 'Tự luận',
};

export const ROLE_LABELS: Record<string, string> = {
  STUDENT: 'Học sinh',
  TEACHER: 'Giáo viên',
  ADMIN: 'Quản trị viên',
};

export const MODE_LABELS: Record<string, string> = {
  PRACTICE: 'Luyện tập',
  SIMULATION: 'Thi thử',
};

export const ATTEMPT_STATUS_LABELS: Record<string, string> = {
  IN_PROGRESS: 'Đang làm',
  SUBMITTED: 'Đã nộp',
  EXPIRED: 'Đã hết giờ',
};

export const LIFECYCLE_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'Bản nháp',
  REVIEW: 'Chờ duyệt',
  APPROVED: 'Đã duyệt',
  PUBLISHED: 'Đã phát hành',
  ARCHIVED: 'Đã lưu trữ',
};

export const AUDIT_EVENT_LABELS: Record<string, string> = {
  LOGIN: 'Đăng nhập',
  LOGOUT: 'Đăng xuất',
  PASSWORD_CHANGED: 'Đổi mật khẩu',
  ACCOUNT_PROVISIONED: 'Khởi tạo tài khoản',
  ATTEMPT_STARTED: 'Bắt đầu làm bài',
  ATTEMPT_SUBMITTED: 'Nộp bài thi',
  ATTEMPT_EXPIRED: 'Hết giờ làm bài',
  SECTION_ADVANCED: 'Chuyển phần thi',
  SECTION_AUTO_ADVANCED: 'Tự động chuyển phần thi khi hết giờ',
  CLIENT_HIDDEN: 'Thí sinh chuyển khỏi cửa sổ thi',
  CLIENT_BLUR: 'Thí sinh mất tiêu điểm cửa sổ thi',
  CLIENT_FULLSCREEN_EXIT: 'Thí sinh thoát toàn màn hình',
  CLIENT_OFFLINE: 'Thí sinh mất kết nối mạng',
  CLIENT_ONLINE: 'Thí sinh kết nối lại mạng',
  ACCESS_CODE_FAILED: 'Nhập sai mã truy cập phòng thi',
  ADMIN_ATTEMPT_GRADED: 'Chấm điểm bài tự luận',
  ADMIN_USER_CREATED: 'Tạo tài khoản',
  ADMIN_USER_UPDATED: 'Cập nhật tài khoản',
  ADMIN_BULK_EXAM_ACCESS: 'Phân quyền hàng loạt',
  ADMIN_EXAM_UPDATED: 'Cập nhật đề thi',
  ADMIN_EXAM_ACCESS_UPDATED: 'Phân quyền đề thi',
  ADMIN_EXAM_IMPORTED: 'Nhập đề thi',
  ADMIN_EXAM_GENERATED: 'Sinh đề ngẫu nhiên',
  ADMIN_EXAM_TYPE_UPDATED: 'Bật/tắt loại kỳ thi',
  ADMIN_BANK_SYNCED_FROM_EXAMS: 'Đồng bộ ngân hàng câu hỏi',
  ADMIN_BANK_BULK_IMPORT: 'Nhập hàng loạt câu hỏi',
  ADMIN_QUESTION_DELETED: 'Xóa câu hỏi',
  ADMIN_IMAGE_UPLOADED: 'Tải lên hình ảnh đề thi',
  ADMIN_AUDIO_UPLOADED: 'Tải lên âm thanh đề thi',
  STUDENT_SPEAKING_AUDIO_UPLOADED: 'Học sinh tải lên bài ghi âm nói',
  ADMIN_CONTEST_CREATED: 'Tạo kỳ thi',
  ADMIN_CONTEST_UPDATED: 'Cập nhật kỳ thi',
  ADMIN_CONTEST_DELETED: 'Xóa kỳ thi',
  ADMIN_ONLINE_CLASS_CREATED: 'Tạo lớp học trực tuyến',
  ADMIN_ONLINE_CLASS_UPDATED: 'Cập nhật lớp học trực tuyến',
  ADMIN_ONLINE_CLASS_DELETED: 'Xóa lớp học trực tuyến',
  ADMIN_ONLINE_CLASS_SESSION_CREATED: 'Thêm buổi học trực tuyến',
  ADMIN_ONLINE_CLASS_SESSION_UPDATED: 'Cập nhật buổi học trực tuyến',
  ADMIN_ONLINE_CLASS_SESSION_DELETED: 'Xóa buổi học trực tuyến',
  ADMIN_ONLINE_CLASS_CONTEST_ASSIGNED: 'Gán kỳ thi vào lớp học',
  ADMIN_ONLINE_CLASS_CONTEST_UNASSIGNED: 'Gỡ kỳ thi khỏi lớp học',
  ADMIN_ONLINE_CLASS_MEMBERS_ADDED: 'Thêm học sinh vào lớp học',
  ADMIN_ONLINE_CLASS_MEMBER_REMOVED: 'Xóa học sinh khỏi lớp học',
  ADMIN_GOOGLE_CONNECTED: 'Kết nối tài khoản Google',
  ADMIN_GOOGLE_DISCONNECTED: 'Ngắt kết nối Google',
  ADMIN_GOOGLE_MEET_SYNCED: 'Tạo/đồng bộ Google Meet & mời email',
  ADMIN_GOOGLE_DRIVE_RECORDING_SYNCED: 'Đồng bộ bản ghi Drive & phân quyền email',
  ADMIN_GOOGLE_MEET_ATTENDANCE_SYNCED: 'Đồng bộ điểm danh Google Meet',
  ADMIN_ONLINE_CLASS_ATTENDANCE_UPDATED: 'Cập nhật điểm danh thủ công',
  ADMIN_ONLINE_CLASS_ATTENDANCE_LINKED: 'Ghép tài khoản Google Meet với học sinh',
  AUTO_SESSION_ENDED_AFTER_TEACHER_LEFT: 'Tự kết thúc buổi học khi giáo viên rời Meet',
  STUDENT_DISCUSSION_CREATED: 'Học sinh gửi câu hỏi trao đổi',
  ADMIN_DISCUSSION_REPLIED: 'Giáo viên trả lời thắc mắc',
  USER_GOOGLE_LINKED: 'Liên kết tài khoản Google',
  ADMIN_USER_GOOGLE_UNLINKED: 'Gỡ liên kết Google của tài khoản',
  LOGIN_FAILED: 'Đăng nhập thất bại',
  SELF_REGISTER_ROSTER: 'Học sinh đăng ký nhận tài khoản',
  TEMP_PASSWORD_ISSUED: 'Cấp lại mật khẩu tạm',
  STUDENT_ENROLLMENT_REQUESTED: 'Gửi yêu cầu tham gia lớp học',
  ADMIN_ROSTER_BULK_IMPORTED: 'Nhập danh sách tra cứu học sinh',
  ADMIN_ROSTER_DELETED: 'Xóa bản ghi tra cứu học sinh',
  ADMIN_ENROLLMENT_APPROVED: 'Duyệt học sinh vào lớp',
  ADMIN_ENROLLMENT_REJECTED: 'Từ chối yêu cầu vào lớp',
  ADMIN_EXAM_CLONED: 'Nhân bản đề thi',
  ADMIN_EXAM_EXPORTED: 'Xuất JSON đề thi',
  ADMIN_EXAM_LIFECYCLE_CHANGED: 'Chuyển trạng thái vòng đời đề thi',
  ADMIN_QUESTION_UPDATED: 'Cập nhật câu hỏi ngân hàng',
  ADMIN_QUESTION_CLONED: 'Nhân bản câu hỏi ngân hàng',
  ADMIN_QUESTION_RESTORED: 'Khôi phục câu hỏi đã lưu trữ',
  ADMIN_ATTEMPTS_EXPORTED: 'Xuất bảng điểm CSV',
};

export {
  getSubjectMatrixPreset,
  type SubjectMatrixPreset,
  type SubjectMatrixRule,
} from './blueprints.ts';
