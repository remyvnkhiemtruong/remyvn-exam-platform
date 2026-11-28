import type { ExamType, ScoringRule, Subject } from '../../types/src/index.ts';
export const subjects: Subject[] = [
  ['toan', 'Toán', 90, 25, 'Sigma'],
  ['ngu-van', 'Ngữ văn', 90, 21, 'BookOpen'],
  ['tieng-anh', 'Tiếng Anh', 60, 25, 'Languages'],
  ['vat-li', 'Vật lí', 60, 25, 'Atom'],
  ['hoa-hoc', 'Hóa học', 60, 25, 'FlaskConical'],
  ['sinh-hoc', 'Sinh học', 60, 25, 'Dna'],
  ['lich-su', 'Lịch sử', 60, 25, 'Landmark'],
  ['dia-li', 'Địa lí', 60, 25, 'Globe'],
].map(([slug, name, minutes, questionCount, icon]) => ({
  slug: String(slug),
  name: String(name),
  minutes: Number(minutes),
  questionCount: Number(questionCount),
  maxPoints: 150,
  icon: String(icon),
}));
export const vsatScoring: ScoringRule = {
  id: 'vsat-raw-2026-v1',
  trueFalse: [0, 1, 2, 3, 6],
  matchingItem: 1.5,
  singleChoice: 6,
  shortAnswer: 6,
  essay: 30,
};
export const registry: ExamType[] = [
  {
    code: 'VSAT',
    slug: 'vsat',
    name: 'V-SAT',
    fullName: 'Đánh giá đầu vào đại học trên máy tính',
    description: 'Luyện từng môn, làm quen với các dạng câu hỏi và phòng thi trên máy tính.',
    status: 'ACTIVE',
    structureVersion: '2026-reference-v1',
    uiVersion: '2027-reference-v1',
    subjects,
    modes: ['PRACTICE', 'SIMULATION'],
    navigation: 'CONTINUOUS_SCROLL',
    timing: 'SERVER_DEADLINE',
    scoringRuleId: vsatScoring.id,
  },
  ...[
    ['VACT', 'vact', 'V-ACT', 'Đánh giá năng lực ĐHQG TP.HCM'],
    ['HSCA', 'hsca', 'H-SCA', 'Đánh giá năng lực chuyên biệt'],
    ['HSA', 'hsa', 'HSA', 'Đánh giá năng lực ĐHQG Hà Nội'],
    ['QDA', 'qda', 'QDA', 'Đánh giá năng lực tuyển sinh khối Quân đội'],
    ['THPT', 'thpt', 'THPT', 'Thi tốt nghiệp trung học phổ thông'],
  ].map(([code, slug, name, fullName]) => ({
    code: code!,
    slug: slug!,
    name: name!,
    fullName: fullName!,
    description: code === 'HSA' || code === 'QDA' ? 'Toán, Ngôn ngữ và phần tự chọn.' : 'Chưa mở.',
    status: (code === 'HSA' || code === 'QDA' ? 'ACTIVE' : 'COMING_SOON') as ExamType['status'],
    structureVersion: code === 'HSA' || code === 'QDA' ? '2026-reference-v1' : null,
    uiVersion: code === 'HSA' || code === 'QDA' ? '2025-screenshot-v1' : null,
    subjects: [],
    modes:
      code === 'HSA' || code === 'QDA' ? (['PRACTICE', 'SIMULATION'] as ExamType['modes']) : [],
    navigation: code === 'HSA' || code === 'QDA' ? 'SEQUENTIAL_SECTIONS' : 'UNCONFIGURED',
    timing: code === 'HSA' || code === 'QDA' ? 'SERVER_SECTION_DEADLINES' : 'UNCONFIGURED',
    scoringRuleId: code === 'HSA' || code === 'QDA' ? 'sectioned-raw-one-point-v1' : null,
  })),
];
export function getExamType(code: string) {
  return registry.find((e) => e.code === code.toUpperCase() || e.slug === code.toLowerCase());
}
