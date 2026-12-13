import { Prisma } from '@prisma/client';
import {
  hscaScoring,
  hscaSubjects,
  thptChoiceScoring,
  thptMathScoring,
  thptScienceScoring,
  thptSubjects,
  vactScoring,
  vactSubjects,
} from '../../../packages/exam-config/src/index.ts';
import { validAnswer } from '../../../packages/exam-core/src/index.ts';
import type {
  AnswerKey,
  Paper,
  Question,
  ScoringRule,
  Section,
} from '../../../packages/types/src/index.ts';

const json = (v: unknown) => v as Prisma.InputJsonValue;

interface PaperSeed {
  id: string;
  typeCode: 'VACT' | 'HSCA' | 'THPT';
  subjectSlug: string;
  title: string;
  year: number;
  kind: string;
  difficulty: string;
  minutes: number;
  maxPoints: number;
  source: string;
  description: string;
  scoringRule: ScoringRule;
  paper: Paper;
  key: AnswerKey;
}

function mcq(
  id: string,
  number: number,
  section: number,
  maxPoints: number,
  text: string,
  opts: [string, string, string, string],
  answer: 'A' | 'B' | 'C' | 'D',
  explanation: string,
): { q: Question; sol: AnswerKey[string] } {
  return {
    q: {
      id,
      number,
      section,
      kind: 'SINGLE_CHOICE',
      prompt: { text },
      options: (['A', 'B', 'C', 'D'] as const).map((oid, i) => ({
        id: oid,
        content: { text: opts[i]! },
      })),
      maxPoints,
    },
    sol: { value: answer, explanation },
  };
}

function tf(
  id: string,
  number: number,
  section: number,
  maxPoints: number,
  text: string,
  stmts: [string, string, string, string],
  answer: [boolean, boolean, boolean, boolean],
  explanation: string,
): { q: Question; sol: AnswerKey[string] } {
  return {
    q: {
      id,
      number,
      section,
      kind: 'TRUE_FALSE',
      prompt: { text },
      statements: stmts.map((s) => ({ text: s })),
      maxPoints,
    },
    sol: { value: answer, explanation },
  };
}

function shortQ(
  id: string,
  number: number,
  section: number,
  maxPoints: number,
  text: string,
  answer: string,
  kind: 'NUMBER' | 'TEXT',
  explanation: string,
): { q: Question; sol: AnswerKey[string] } {
  return {
    q: {
      id,
      number,
      section,
      kind: 'SHORT_ANSWER',
      prompt: { text },
      input: { kind, maxLength: 30 },
      maxPoints,
    },
    sol: { value: answer, normalization: kind, explanation },
  };
}

function buildPaperSeed(
  meta: Omit<PaperSeed, 'paper' | 'key'>,
  sections: Section[],
  items: Array<{ q: Question; sol: AnswerKey[string] }>,
): PaperSeed {
  const questions = items.map((x) => x.q);
  const key: AnswerKey = {};
  for (const x of items) key[x.q.id] = x.sol;
  return {
    ...meta,
    paper: { questions, passages: [], sections },
    key,
  };
}

// 1. V-ACT (ĐHQG-HCM 2025-2026: 3 phần — Sử dụng ngôn ngữ, Toán học, Tư duy khoa học)
const vactPaper = buildPaperSeed(
  {
    id: 'vact-tong-hop-01-2026',
    typeCode: 'VACT',
    subjectSlug: 'vact-tong-hop',
    title: 'Đề luyện tập V-ACT ĐHQG TP.HCM — Cấu trúc 2026 (Đề số 01)',
    year: 2026,
    kind: 'PRACTICE',
    difficulty: 'STANDARD',
    minutes: 150,
    maxPoints: 120,
    source: 'Biên soạn theo cấu trúc V-ACT 2025–2026 của ĐHQG TP.HCM.',
    description:
      'Đề làm quen cấu trúc 3 phần V-ACT (Sử dụng ngôn ngữ Tiếng Việt & Tiếng Anh, Toán học, Tư duy khoa học — Logic & Suy luận khoa học).',
    scoringRule: vactScoring,
  },
  [
    {
      id: 1,
      title: 'Phần 1. Sử dụng ngôn ngữ (Tiếng Việt & Tiếng Anh)',
      instruction: 'Chọn một phương án đúng nhất A, B, C hoặc D cho mỗi câu hỏi.',
      maxPoints: 40,
    },
    {
      id: 2,
      title: 'Phần 2. Toán học',
      instruction: 'Đánh giá tư duy định lượng, giải tích, đại số, hình học và xác suất thống kê.',
      maxPoints: 40,
    },
    {
      id: 3,
      title: 'Phần 3. Tư duy khoa học (Logic, phân tích số liệu & suy luận khoa học)',
      instruction: 'Đọc kỹ dữ liệu và chọn phương án suy luận chính xác nhất.',
      maxPoints: 40,
    },
  ],
  [
    mcq('vact-1', 1, 1, 10, 'Trong câu "Dù thời tiết không thuận lợi nhưng đội tuyển vẫn hoàn thành xuất sắc bài thi", lỗi diễn đạt nằm ở đâu?', ['Thiếu chủ ngữ', 'Dùng thừa cặp quan hệ từ "Dù... nhưng..."', 'Sai trật tự từ', 'Dùng sai dấu câu'], 'B', 'Theo chuẩn ngữ pháp tiếng Việt, không dùng đồng thời cả "dù" và "nhưng" trong cùng một câu ghép chỉ quan hệ tương phản.'),
    mcq('vact-2', 2, 1, 10, 'Từ nào sau đây viết đúng chính tả tiếng Việt?', ['Sát nhập', 'Sáp nhập', 'Xáp nhập', 'Xát nhập'], 'B', '"Sáp nhập" là cách viết đúng chính tả.'),
    mcq('vact-3', 3, 1, 10, 'Choose the correct sentence: "Neither the students nor the teacher ____ informed about the schedule change."', ['were', 'was', 'have been', 'are'], 'B', 'With "Neither... nor...", the verb agrees with the closer subject ("the teacher" -> singular "was").'),
    mcq('vact-4', 4, 1, 10, 'The word "mitigate" in "Trees help mitigate urban heat islands" is closest in meaning to:', ['worsen', 'alleviate', 'measure', 'ignore'], 'B', '"Mitigate" means to make less severe, closest to "alleviate".'),
    mcq('vact-5', 5, 2, 10, 'Giá trị cực tiểu của hàm số y = x^3 - 3x + 2 bằng bao nhiêu?', ['0', '2', '4', '-2'], 'A', "y' = 3x^2 - 3 = 0 => x = ±1. Tại x = 1, y(1) = 0 là giá trị cực tiểu."),
    mcq('vact-6', 6, 2, 10, 'Tích phân từ 0 đến 2 của (3x^2 + 1) dx bằng:', ['8', '10', '12', '6'], 'B', 'Nguyên hàm là x^3 + x; thế cận [0, 2] cho 8 + 2 = 10.'),
    mcq('vact-7', 7, 2, 10, 'Một hộp có 4 bi đỏ và 6 bi xanh. Lấy ngẫu nhiên 2 bi. Xác suất để lấy được 2 bi cùng màu là:', ['7/15', '8/15', '2/5', '1/3'], 'A', 'Số cách: C(4,2)+C(6,2)=6+15=21 trên C(10,2)=45 => 21/45 = 7/15.'),
    mcq('vact-8', 8, 2, 10, 'Nghiệm của phương trình log2(x - 1) = 3 là:', ['x = 7', 'x = 8', 'x = 9', 'x = 10'], 'C', 'x - 1 = 2^3 = 8 => x = 9.'),
    mcq('vact-9', 9, 3, 10, 'Nếu mọi A đều là B và không có B nào là C, kết luận nào chắc chắn đúng?', ['Một số A là C', 'Không có A nào là C', 'Mọi C đều là A', 'Một số B là C'], 'B', 'Vì A ⊂ B và B ∩ C = ∅ nên A ∩ C = ∅.'),
    mcq('vact-10', 10, 3, 10, 'Doanh thu quý I đạt 200 tỉ, quý II tăng 20% so với quý I, quý III giảm 10% so với quý II. Doanh thu quý III là:', ['216 tỉ', '220 tỉ', '210 tỉ', '224 tỉ'], 'A', 'Quý II: 200 × 1,2 = 240 tỉ; Quý III: 240 × 0,9 = 216 tỉ.'),
    mcq('vact-11', 11, 3, 10, 'Khi tăng nhiệt độ của một khối khí lí tưởng trong bình kín (thể tích không đổi) từ 300 K lên 450 K, áp suất khí thay đổi thế nào?', ['Giảm 1,5 lần', 'Tăng 1,5 lần', 'Tăng 2 lần', 'Không đổi'], 'B', 'Theo định luật Charles (đẳng tích), p tỉ lệ thuận với T => 450/300 = 1,5 lần.'),
    mcq('vact-12', 12, 3, 10, 'Trong phản ứng quang hợp ở thực vật C3, khí O2 được giải phóng có nguồn gốc từ chất nào?', ['CO2', 'H2O', 'C6H12O6', 'ATP'], 'B', 'Quá trình quang phân li nước (H2O) giải phóng O2.'),
  ],
);

// 2. THPT 2025-2026 Toán (3 phần chuẩn Bộ GD&ĐT: Phần I MCQ 0.25đ, Phần II Đúng/Sai 0.1-0.25-0.5-1.0đ, Phần III Trả lời ngắn 0.5đ -> tổng 10 điểm!)
const thptMathPaper = buildPaperSeed(
  {
    id: 'thpt-toan-01-2026',
    typeCode: 'THPT',
    subjectSlug: 'thpt-toan',
    title: 'Đề thi thử Tốt nghiệp THPT 2026 — Môn Toán (Chuẩn GDPT 2018)',
    year: 2026,
    kind: 'MOCK',
    difficulty: 'STANDARD',
    minutes: 90,
    maxPoints: 10,
    source: 'Biên soạn theo cấu trúc đề thi Tốt nghiệp THPT 2025–2026 của Bộ GD&ĐT.',
    description:
      'Đề chuẩn 22 câu thang 10 điểm: Phần I gồm 12 câu trắc nghiệm 4 lựa chọn (3đ), Phần II gồm 4 câu Đúng/Sai (4đ), Phần III gồm 6 câu trả lời ngắn (3đ).',
    scoringRule: thptMathScoring,
  },
  [
    { id: 1, title: 'Phần I. Câu trắc nghiệm nhiều phương án lựa chọn (12 câu · 3,0 điểm)', instruction: 'Mỗi câu đúng được 0,25 điểm.', maxPoints: 3 },
    { id: 2, title: 'Phần II. Câu trắc nghiệm đúng sai (4 câu · 4,0 điểm)', instruction: 'Đúng 1 ý: 0,1đ · 2 ý: 0,25đ · 3 ý: 0,5đ · 4 ý: 1,0đ.', maxPoints: 4 },
    { id: 3, title: 'Phần III. Câu trắc nghiệm trả lời ngắn (6 câu · 3,0 điểm)', instruction: 'Mỗi câu đúng được 0,5 điểm.', maxPoints: 3 },
  ],
  [
    mcq('thpt-m-1', 1, 1, 0.25, 'Tập xác định của hàm số y = log3(x - 2) là:', ['(2; +∞)', '[2; +∞)', '(-∞; 2)', 'R \\ {2}'], 'A', 'Điều kiện x - 2 > 0 <=> x > 2.'),
    mcq('thpt-m-2', 2, 1, 0.25, 'Nguyên hàm của hàm số f(x) = cos(x) là:', ['sin(x) + C', '-sin(x) + C', 'cos(x) + C', '-cos(x) + C'], 'A', '(sin x)\' = cos x.'),
    mcq('thpt-m-3', 3, 1, 0.25, 'Trong không gian Oxyz, vectơ pháp tuyến của mặt phẳng (P): 2x - y + 3z - 5 = 0 là:', ['(2; -1; 3)', '(2; 1; 3)', '(-2; -1; 3)', '(2; -1; -5)'], 'A', 'Hệ số của x, y, z là (2; -1; 3).'),
    mcq('thpt-m-4', 4, 1, 0.25, 'Cho cấp số cộng (un) có u1 = 3 và công sai d = 4. Giá trị u5 bằng:', ['15', '19', '23', '16'], 'B', 'u5 = u1 + 4d = 3 + 16 = 19.'),
    mcq('thpt-m-5', 5, 1, 0.25, 'Đường tiệm cận đứng của đồ thị hàm số y = (2x + 1)/(x - 3) là:', ['x = 3', 'x = 2', 'y = 2', 'x = -3'], 'A', 'Mẫu bằng 0 tại x = 3 và tử khác 0.'),
    mcq('thpt-m-6', 6, 1, 0.25, 'Thể tích khối chóp có diện tích đáy B = 12 và chiều cao h = 5 là:', ['60', '20', '30', '15'], 'B', 'V = (1/3)Bh = (1/3)*12*5 = 20.'),
    mcq('thpt-m-7', 7, 1, 0.25, 'Nghiệm của phương trình 2^(x+1) = 16 là:', ['x = 2', 'x = 3', 'x = 4', 'x = 5'], 'B', '2^(x+1) = 2^4 => x + 1 = 4 => x = 3.'),
    mcq('thpt-m-8', 8, 1, 0.25, 'Khoảng biến thiên của mẫu số liệu {4, 7, 9, 12, 15, 20} là:', ['16', '15', '11', '20'], 'A', 'R = max - min = 20 - 4 = 16.'),
    mcq('thpt-m-9', 9, 1, 0.25, 'Đạo hàm của hàm số y = e^(2x) là:', ['2e^(2x)', 'e^(2x)', '2xe^(2x-1)', '(1/2)e^(2x)'], 'A', '(e^u)\' = u\'e^u = 2e^(2x).'),
    mcq('thpt-m-10', 10, 1, 0.25, 'Trong Oxyz, khoảng cách từ điểm A(1; 2; 2) đến gốc tọa độ O là:', ['3', '5', '√5', '9'], 'A', 'OA = √(1 + 4 + 4) = 3.'),
    mcq('thpt-m-11', 11, 1, 0.25, 'Tích vô hướng của hai vectơ u = (1; -2; 3) và v = (2; 1; 0) bằng:', ['0', '2', '-2', '4'], 'A', '1*2 + (-2)*1 + 3*0 = 0.'),
    mcq('thpt-m-12', 12, 1, 0.25, 'Giá trị lớn nhất của hàm số y = -x^2 + 4x + 1 trên R là:', ['5', '4', '1', '6'], 'A', 'y = -(x - 2)^2 + 5 <= 5.'),
    tf('thpt-m-13', 13, 2, 1, 'Cho hàm số f(x) = x^3 - 3x^2 + 2.', ['a) f\'(x) = 3x^2 - 6x.', 'b) Hàm số đồng biến trên khoảng (0; 2).', 'c) Đồ thị đi qua điểm (0; 2).', 'd) Giá trị cực đại của hàm số bằng 2.'], [true, false, true, true], 'f\'(x) = 3x(x-2) < 0 trên (0; 2) nên nghịch biến trên (0; 2); cực đại tại x=0 với f(0)=2.'),
    tf('thpt-m-14', 14, 2, 1, 'Một vật chuyển động thẳng với vận tốc v(t) = 2t + 4 (m/s), t >= 0.', ['a) Gia tốc của vật không đổi và bằng 2 m/s^2.', 'b) Vận tốc tại thời điểm t = 3s là 10 m/s.', 'c) Quãng đường đi được trong 2 giây đầu là 12 m.', 'd) Tại t = 0 vật đứng yên.'], [true, true, true, false], 'a = v\'(t) = 2; v(3)=10; s(0->2) = [t^2 + 4t]_0^2 = 12 m; v(0) = 4 m/s != 0.'),
    tf('thpt-m-15', 15, 2, 1, 'Trong không gian Oxyz, cho mặt cầu (S): (x - 1)^2 + (y + 2)^2 + z^2 = 9.', ['a) Tâm mặt cầu là I(1; -2; 0).', 'b) Bán kính mặt cầu là R = 9.', 'c) Điểm M(1; 1; 0) nằm trên mặt cầu (S).', 'd) Mặt phẳng z = 3 tiếp xúc với mặt cầu (S).'], [true, false, true, true], 'R = √9 = 3; IM = 3 nên M thuộc (S); d(I, z=3) = 3 = R nên tiếp xúc.'),
    tf('thpt-m-16', 16, 2, 1, 'Xét hai biến cố độc lập A và B với P(A) = 0,4 và P(B) = 0,5.', ['a) P(A ∩ B) = 0,2.', 'b) P(A ∪ B) = 0,9.', 'c) P(A | B) = 0,4.', 'd) P(không A và không B) = 0,3.'], [true, false, true, true], 'P(A∩B)=0,2; P(A∪B)=0,4+0,5-0,2=0,7; P(A|B)=P(A)=0,4; P(A\'∩B\')=0,6*0,5=0,3.'),
    shortQ('thpt-m-17', 17, 3, 0.5, 'Tính tích phân từ 0 đến 3 của (2x + 1) dx.', '12', 'NUMBER', '[x^2 + x]_0^3 = 9 + 3 = 12.'),
    shortQ('thpt-m-18', 18, 3, 0.5, 'Tìm tổng các nghiệm của phương trình x^2 - 7x + 10 = 0.', '7', 'NUMBER', 'Theo định lí Viète, x1 + x2 = 7.'),
    shortQ('thpt-m-19', 19, 3, 0.5, 'Cho hình lập phương cạnh a = 4. Tính thể tích của hình lập phương đó.', '64', 'NUMBER', 'V = a^3 = 4^3 = 64.'),
    shortQ('thpt-m-20', 20, 3, 0.5, 'Có bao nhiêu số tự nhiên gồm 2 chữ số khác nhau lập từ tập {1, 2, 3, 4}?', '12', 'NUMBER', 'Chỉnh hợp A(4,2) = 4 × 3 = 12.'),
    shortQ('thpt-m-21', 21, 3, 0.5, 'Tính khoảng cách từ điểm M(0; 0; 5) đến mặt phẳng (Oxy).', '5', 'NUMBER', 'd(M, (Oxy)) = |zM| = 5.'),
    shortQ('thpt-m-22', 22, 3, 0.5, 'Cho log10(a) = 2. Tính giá trị của a.', '100', 'NUMBER', 'a = 10^2 = 100.'),
  ],
);

// 3. THPT 2025-2026 Vật lí (50 phút, 3 phần: 4 lựa chọn + Đúng/Sai + Trả lời ngắn)
const thptPhysicsPaper = buildPaperSeed(
  {
    id: 'thpt-vat-li-01-2026',
    typeCode: 'THPT',
    subjectSlug: 'thpt-vat-li',
    title: 'Đề luyện tập nhanh THPT 2026 — Môn Vật lí (Chuẩn GDPT 2018)',
    year: 2026,
    kind: 'PRACTICE',
    difficulty: 'STANDARD',
    minutes: 25,
    maxPoints: 3.5,
    source: 'Biên soạn theo cấu trúc đề thi Tốt nghiệp THPT 2025–2026 của Bộ GD&ĐT.',
    description:
      'Đề luyện tập nhanh (MINI/PRACTICE) Vật lí gồm 8 câu (3,5 điểm) theo 3 phần: Trắc nghiệm 4 lựa chọn, Đúng/Sai 4 ý và Trả lời ngắn.',
    scoringRule: thptScienceScoring,
  },
  [
    { id: 1, title: 'Phần I. Trắc nghiệm nhiều phương án lựa chọn', instruction: 'Mỗi câu đúng được 0,25 điểm.', maxPoints: 1 },
    { id: 2, title: 'Phần II. Trắc nghiệm đúng sai', instruction: 'Đúng 1 ý: 0,1đ · 2 ý: 0,25đ · 3 ý: 0,5đ · 4 ý: 1,0đ.', maxPoints: 2 },
    { id: 3, title: 'Phần III. Trắc nghiệm trả lời ngắn', instruction: 'Mỗi câu đúng được 0,25 điểm.', maxPoints: 0.5 },
  ],
  [
    mcq('thpt-p-1', 1, 1, 0.25, 'Đơn vị của nhiệt dung riêng trong hệ SI là:', ['J/(kg.K)', 'J/K', 'J/kg', 'W/(m.K)'], 'A', 'c = Q/(m.ΔT) có đơn vị J/(kg.K).'),
    mcq('thpt-p-2', 2, 1, 0.25, 'Trong quá trình đẳng nhiệt của một lượng khí lí tưởng, áp suất tỉ lệ nghịch với:', ['Thể tích', 'Nhiệt độ tuyệt đối', 'Khối lượng mol', 'Số mol'], 'A', 'Định luật Boyle: p.V = hằng số.'),
    mcq('thpt-p-3', 3, 1, 0.25, 'Đơn vị của từ thông là:', ['Vêbe (Wb)', 'Tesla (T)', 'Ampe (A)', 'Vôn (V)'], 'A', 'Từ thông Φ có đơn vị Wb.'),
    mcq('thpt-p-4', 4, 1, 0.25, 'Hạt nhân nguyên tử được cấu tạo bởi các hạt:', ['Proton và neutron', 'Proton và electron', 'Electron và neutron', 'Chỉ gồm proton'], 'A', 'Hạt nhân gồm các nucleon (proton và neutron).'),
    tf('thpt-p-5', 5, 2, 1, 'Một ấm điện đun nóng 2 kg nước từ 20°C lên 100°C. Biết nhiệt dung riêng của nước là 4200 J/(kg.K).', ['a) Độ tăng nhiệt độ của nước là 80 K.', 'b) Nhiệt lượng nước thu vào là 672 kJ.', 'c) Khi nước đang sôi ở 100°C, nhiệt độ nước tiếp tục tăng.', 'd) Nếu công suất ấm là 1680 W (hiệu suất 100%) thì thời gian đun là 400 s.'], [true, true, false, true], 'Q = 2*4200*80 = 672000 J = 672 kJ; t = Q/P = 400 s; khi sôi nhiệt độ không đổi.'),
    tf('thpt-p-6', 6, 2, 1, 'Xét dòng điện xoay chiều có cường độ i = 2√2 cos(100πt) (A).', ['a) Cường độ dòng điện cực đại là 2√2 A.', 'b) Cường độ dòng điện hiệu dụng là 2 A.', 'c) Tần số dòng điện là 50 Hz.', 'd) Chu kì dòng điện là 0,01 s.'], [true, true, true, false], 'f = 100π/(2π) = 50 Hz => T = 1/50 = 0,02 s.'),
    shortQ('thpt-p-7', 7, 3, 0.25, 'Một khung dây phẳng diện tích 0,05 m^2 đặt vuông góc với cảm ứng từ B = 0,4 T. Tính từ thông (Wb).', '0.02', 'NUMBER', 'Φ = B.S.cos(0°) = 0,4 × 0,05 = 0,02 Wb.'),
    shortQ('thpt-p-8', 8, 3, 0.25, 'Tần số của sóng điện từ có bước sóng 3 m trong chân không là bao nhiêu MHz? (c = 3×10^8 m/s)', '100', 'NUMBER', 'f = c/λ = 3×10^8 / 3 = 10^8 Hz = 100 MHz.'),
  ],
);

// 4. H-SCA Toán (ĐHSP TP.HCM / HCMUE 2025-2026: 90 phút, 3 phần — Trắc nghiệm, Khai thác dữ liệu, Điền đáp số)
const hscaMathPaper = buildPaperSeed(
  {
    id: 'hsca-toan-01-2026',
    typeCode: 'HSCA',
    subjectSlug: 'hsca-toan',
    title: 'Đề luyện tập nhanh H-SCA ĐHSP TP.HCM — Môn Toán học (Đề số 01)',
    year: 2026,
    kind: 'PRACTICE',
    difficulty: 'STANDARD',
    minutes: 30,
    maxPoints: 2.5,
    source: 'Biên soạn theo cấu trúc H-SCA 2025–2026 của Trường ĐHSP TP.HCM (HCMUE).',
    description:
      'Đề luyện tập nhanh (MINI/PRACTICE) môn Toán gồm 10 câu (2,5 điểm) theo 3 phần: Trắc nghiệm nhiều lựa chọn, Khai thác dữ liệu tổng hợp và Điền đáp số.',
    scoringRule: hscaScoring,
  },
  [
    { id: 1, title: 'Phần 1. Câu hỏi đơn — Trắc nghiệm nhiều lựa chọn', instruction: 'Chọn phương án đúng nhất cho từng câu hỏi.', maxPoints: 1 },
    { id: 2, title: 'Phần 2. Khai thác dữ liệu tổng hợp', instruction: 'Đọc dữ liệu bài toán và trả lời chùm câu hỏi liên quan.', maxPoints: 0.75 },
    { id: 3, title: 'Phần 3. Câu hỏi điền đáp số', instruction: 'Tính toán và nhập trực tiếp đáp số vào ô trống.', maxPoints: 0.75 },
  ],
  [
    mcq('hsca-m-1', 1, 1, 0.25, 'Số điểm cực trị của hàm số y = x^4 - 2x^2 + 3 là:', ['1', '2', '3', '0'], 'C', 'a.b = 1*(-2) < 0 nên hàm trùng phương có 3 cực trị.'),
    mcq('hsca-m-2', 2, 1, 0.25, 'Tập nghiệm của bất phương trình 3^x > 27 là:', ['(3; +∞)', '[3; +∞)', '(9; +∞)', '(-∞; 3)'], 'A', '3^x > 3^3 <=> x > 3.'),
    mcq('hsca-m-3', 3, 1, 0.25, 'Giá trị của tổ hợp C(6, 2) bằng:', ['15', '30', '12', '20'], 'A', 'C(6,2) = 6*5/2 = 15.'),
    mcq('hsca-m-4', 4, 1, 0.25, 'Trong Oxyz, mặt phẳng đi qua A(1; 0; 0), B(0; 2; 0), C(0; 0; 3) có phương trình đoạn chắn là:', ['x/1 + y/2 + z/3 = 1', 'x/1 + y/2 + z/3 = 0', 'x + 2y + 3z = 1', 'x/3 + y/2 + z/1 = 1'], 'A', 'Phương trình đoạn chắn: x/a + y/b + z/c = 1.'),
    mcq('hsca-m-5', 5, 2, 0.25, '[Dữ liệu: Một doanh nghiệp sản xuất x sản phẩm với hàm chi phí C(x) = x^2 + 20x + 100 và giá bán cố định 60/sản phẩm]. Hàm lợi nhuận L(x) là:', ['-x^2 + 40x - 100', 'x^2 + 40x - 100', '-x^2 + 80x - 100', '60x - x^2 + 100'], 'A', 'L(x) = 60x - (x^2 + 20x + 100) = -x^2 + 40x - 100.'),
    mcq('hsca-m-6', 6, 2, 0.25, '[Tiếp dữ liệu trên] Số sản phẩm x để lợi nhuận đạt cực đại là:', ['10', '20', '30', '40'], 'B', "L'(x) = -2x + 40 = 0 => x = 20."),
    mcq('hsca-m-7', 7, 2, 0.25, '[Tiếp dữ liệu trên] Lợi nhuận cực đại mà doanh nghiệp có thể đạt được là:', ['200', '300', '400', '500'], 'B', 'L(20) = -400 + 800 - 100 = 300.'),
    shortQ('hsca-m-8', 8, 3, 0.25, 'Tính giới hạn lim (x -> 2) của (x^2 - 4)/(x - 2).', '4', 'NUMBER', '(x^2 - 4)/(x - 2) = x + 2 -> 4 khi x -> 2.'),
    shortQ('hsca-m-9', 9, 3, 0.25, 'Tính diện tích hình phẳng giới hạn bởi y = x^2, trục hoành, x = 0 và x = 3.', '9', 'NUMBER', 'S = ∫_0^3 x^2 dx = [x^3/3]_0^3 = 9.'),
    shortQ('hsca-m-10', 10, 3, 0.25, 'Tìm hệ số góc tiếp tuyến của đồ thị y = x^3 - 2x tại điểm có hoành độ x0 = 2.', '10', 'NUMBER', "y' = 3x^2 - 2 => y'(2) = 12 - 2 = 10."),
  ],
);

// 5. THPT Tiếng Anh (50 phút, 4 lựa chọn)
const thptEnglishPaper = buildPaperSeed(
  {
    id: 'thpt-tieng-anh-01-2026',
    typeCode: 'THPT',
    subjectSlug: 'thpt-tieng-anh',
    title: 'Đề luyện tập nhanh THPT 2026 — Môn Tiếng Anh (Chuẩn GDPT 2018)',
    year: 2026,
    kind: 'PRACTICE',
    difficulty: 'STANDARD',
    minutes: 10,
    maxPoints: 1,
    source: 'Biên soạn theo cấu trúc đề thi Tốt nghiệp THPT 2025–2026 của Bộ GD&ĐT.',
    description: 'Đề luyện tập nhanh (MINI/PRACTICE) Tiếng Anh gồm 4 câu trắc nghiệm 4 lựa chọn (1,0 điểm).',
    scoringRule: thptChoiceScoring,
  },
  [
    { id: 1, title: 'Phần I. Trắc nghiệm nhiều phương án lựa chọn', instruction: 'Chọn một đáp án đúng nhất A, B, C hoặc D.', maxPoints: 1 },
  ],
  [
    mcq('thpt-en-1', 1, 1, 0.25, 'She has been working at this research center ____ 2022.', ['since', 'for', 'during', 'from'], 'A', 'Use "since" with a specific point in time (2022).'),
    mcq('thpt-en-2', 2, 1, 0.25, 'If the team ____ earlier, they would have caught the first train.', ['left', 'had left', 'leaves', 'would leave'], 'B', 'Third conditional: If + past perfect, would have + V3.'),
    mcq('thpt-en-3', 3, 1, 0.25, 'Renewable energy plays a crucial ____ in reducing carbon emissions.', ['role', 'rule', 'roll', 'route'], 'A', 'Collocation: "play a crucial role in".'),
    mcq('thpt-en-4', 4, 1, 0.25, 'Not only ____ the exam, but she also received a scholarship.', ['she passed', 'did she pass', 'passed she', 'she did pass'], 'B', 'Inversion after "Not only" at the beginning of a sentence: did + S + V.'),
  ],
);

export const newExamPapers: PaperSeed[] = [
  vactPaper,
  thptMathPaper,
  thptPhysicsPaper,
  thptEnglishPaper,
  hscaMathPaper,
];

export async function provisionNewExams(tx: Prisma.TransactionClient) {
  const subjectGroups: Array<{ typeCode: string; items: typeof vactSubjects }> = [
    { typeCode: 'VACT', items: vactSubjects },
    { typeCode: 'HSCA', items: hscaSubjects },
    { typeCode: 'THPT', items: thptSubjects },
  ];

  for (const group of subjectGroups) {
    for (const s of group.items) {
      await tx.subject.upsert({
        where: { slug: s.slug },
        create: { slug: s.slug, name: s.name, typeCode: group.typeCode, config: json(s) },
        update: { name: s.name, config: json(s) },
      });
    }
  }

  for (const item of newExamPapers) {
    for (const q of item.paper.questions) {
      if (!item.key[q.id] || !validAnswer(q, item.key[q.id]!.value)) {
        throw new Error(`Invalid answer key in ${item.id} question ${q.id}`);
      }
    }
    await tx.exam.upsert({
      where: { id: item.id },
      create: {
        id: item.id,
        typeCode: item.typeCode,
        subjectSlug: item.subjectSlug,
        title: item.title,
        year: item.year,
        kind: item.kind,
        difficulty: item.difficulty,
        published: true,
      },
      update: {},
    });
    const existing = await tx.examVersion.findUnique({
      where: { examId_version: { examId: item.id, version: 1 } },
    });
    if (!existing) {
      await tx.examVersion.create({
        data: {
          id: `${item.id}-v1`,
          examId: item.id,
          version: 1,
          structureVersion: '2026-reference-v1',
          uiVersion: '2026-reference-v1',
          minutes: item.minutes,
          maxPoints: item.maxPoints,
          source: item.source,
          description: item.description,
          paper: json(item.paper),
          answerKey: json(item.key),
          scoringRule: json(item.scoringRule),
        },
      });
    }
  }
}
