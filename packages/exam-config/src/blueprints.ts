export interface ExamSectionBlueprint {
  id: number;
  title: string;
  questionCount: number;
  minutes?: number;
  maxPoints: number;
  allowBackNavigation?: boolean;
  pilotQuestionsSupported?: boolean;
}

export interface ExamBlueprint {
  code: 'VSAT' | 'HSA' | 'QDA' | 'VACT' | 'HSCA' | 'THPT';
  name: string;
  provider: string;
  regulationYear: number;
  regulationVersion: string;
  deliveryModeOfficial: 'COMPUTER_BASED' | 'PAPER_BASED' | 'HYBRID';
  platformDeliveryMode: 'COMPUTER_SIMULATION' | 'ONLINE_PRACTICE';
  totalMinutes: number;
  totalQuestions: number;
  maxRawPoints: number;
  scaledScoreType: 'RAW' | 'IRT_CALIBRATED_REQUIRED' | 'SUBJECT_10_SCALE';
  navigationPolicy: 'CONTINUOUS_SCROLL' | 'SEQUENTIAL_LOCKED_SECTIONS';
  pilotQuestionsAllowed: boolean;
  sections: ExamSectionBlueprint[];
  notes: string[];
}

export const examBlueprints: Record<ExamBlueprint['code'], ExamBlueprint> = {
  VSAT: {
    code: 'VSAT',
    name: 'V-SAT',
    provider: 'Trung tâm Khảo thí quốc gia (Bộ GD&ĐT) & các trường ĐH',
    regulationYear: 2026,
    regulationVersion: 'vsat-2026-v1',
    deliveryModeOfficial: 'COMPUTER_BASED',
    platformDeliveryMode: 'COMPUTER_SIMULATION',
    totalMinutes: 90, // Toán & Ngữ văn 90p; 6 môn còn lại 60p
    totalQuestions: 25, // Ngữ văn 21 câu (có tự luận 30đ)
    maxRawPoints: 150,
    scaledScoreType: 'RAW',
    navigationPolicy: 'CONTINUOUS_SCROLL',
    pilotQuestionsAllowed: false,
    sections: [
      { id: 1, title: 'Đúng / Sai (4 mệnh đề)', questionCount: 9, maxPoints: 54 },
      { id: 2, title: 'Trắc nghiệm 4 lựa chọn', questionCount: 6, maxPoints: 36 },
      { id: 3, title: 'Ghép cặp', questionCount: 5, maxPoints: 30 },
      { id: 4, title: 'Trả lời ngắn / Tự luận', questionCount: 5, maxPoints: 30 },
    ],
    notes: [
      '8 môn thi độc lập: Toán, Ngữ văn (90 phút); Tiếng Anh, Vật lí, Hóa học, Sinh học, Lịch sử, Địa lí (60 phút).',
      'Điểm thô tối đa 150 điểm; điểm năng lực chuẩn hóa phụ thuộc đợt thi thực tế, không tự suy diễn.',
    ],
  },
  HSA: {
    code: 'HSA',
    name: 'HSA',
    provider: 'Trung tâm Khảo thí ĐHQG Hà Nội',
    regulationYear: 2026,
    regulationVersion: 'hsa-2026-v1',
    deliveryModeOfficial: 'COMPUTER_BASED',
    platformDeliveryMode: 'COMPUTER_SIMULATION',
    totalMinutes: 195,
    totalQuestions: 150,
    maxRawPoints: 150,
    scaledScoreType: 'RAW',
    navigationPolicy: 'SEQUENTIAL_LOCKED_SECTIONS',
    pilotQuestionsAllowed: true,
    sections: [
      {
        id: 1,
        title: 'Phần 1. Toán học và Xử lý số liệu',
        questionCount: 50,
        minutes: 75,
        maxPoints: 50,
        allowBackNavigation: false,
        pilotQuestionsSupported: true,
      },
      {
        id: 2,
        title: 'Phần 2. Văn học - Ngôn ngữ',
        questionCount: 50,
        minutes: 60,
        maxPoints: 50,
        allowBackNavigation: false,
        pilotQuestionsSupported: true,
      },
      {
        id: 3,
        title: 'Phần 3. Khoa học (chọn 3/5 chủ đề) hoặc Tiếng Anh',
        questionCount: 50,
        minutes: 60,
        maxPoints: 50,
        allowBackNavigation: false,
        pilotQuestionsSupported: true,
      },
    ],
    notes: [
      'Không được quay lại phần thi đã kết thúc.',
      'Có thể cài cắm câu hỏi thử nghiệm không tính điểm (isPilot: true).',
    ],
  },
  QDA: {
    code: 'QDA',
    name: 'QDA',
    provider: 'Ban Tuyển sinh quân sự - Bộ Quốc phòng',
    regulationYear: 2026,
    regulationVersion: 'qda-2026-v1',
    deliveryModeOfficial: 'COMPUTER_BASED',
    platformDeliveryMode: 'COMPUTER_SIMULATION',
    totalMinutes: 195,
    totalQuestions: 150,
    maxRawPoints: 150,
    scaledScoreType: 'RAW',
    navigationPolicy: 'SEQUENTIAL_LOCKED_SECTIONS',
    pilotQuestionsAllowed: true,
    sections: [
      {
        id: 1,
        title: 'Phần 1. Toán học và Xử lý số liệu',
        questionCount: 50,
        minutes: 80,
        maxPoints: 50,
        allowBackNavigation: false,
        pilotQuestionsSupported: true,
      },
      {
        id: 2,
        title: 'Phần 2. Văn học - Ngôn ngữ',
        questionCount: 50,
        minutes: 55,
        maxPoints: 50,
        allowBackNavigation: false,
        pilotQuestionsSupported: true,
      },
      {
        id: 3,
        title: 'Phần 3. Khoa học (QĐ01-QĐ04: 2 môn × 25 câu) hoặc Tiếng Anh (QĐ05)',
        questionCount: 50,
        minutes: 60,
        maxPoints: 50,
        allowBackNavigation: false,
        pilotQuestionsSupported: true,
      },
    ],
    notes: [
      'Cấu trúc thời gian độc lập với HSA: 80 phút - 55 phút - 60 phút.',
      'Phần 3 chọn 1 trong 4 tổ hợp cặp môn Khoa học (Lý-Hóa, Hóa-Sinh, Lý-Sinh, Sử-Địa) hoặc Tiếng Anh.',
    ],
  },
  VACT: {
    code: 'VACT',
    name: 'V-ACT',
    provider: 'Trung tâm Khảo thí và Đánh giá Chất lượng Đào tạo - ĐHQG TP.HCM',
    regulationYear: 2026,
    regulationVersion: 'vact-2026-v1',
    deliveryModeOfficial: 'PAPER_BASED',
    platformDeliveryMode: 'ONLINE_PRACTICE',
    totalMinutes: 150,
    totalQuestions: 120,
    maxRawPoints: 1200,
    scaledScoreType: 'IRT_CALIBRATED_REQUIRED',
    navigationPolicy: 'CONTINUOUS_SCROLL',
    pilotQuestionsAllowed: false,
    sections: [
      {
        id: 1,
        title: 'Phần 1. Sử dụng ngôn ngữ (Tiếng Việt 30 + Tiếng Anh 30)',
        questionCount: 60,
        maxPoints: 600,
      },
      {
        id: 2,
        title: 'Phần 2. Toán học',
        questionCount: 30,
        maxPoints: 300,
      },
      {
        id: 3,
        title: 'Phần 3. Tư duy khoa học (Logic & Số liệu 12 + Suy luận KH 18)',
        questionCount: 30,
        maxPoints: 300,
      },
    ],
    notes: [
      'Kỳ thi V-ACT chính thức thi trắc nghiệm trên giấy; chế độ trên nền tảng là luyện tập / thi thử trực tuyến.',
      'Điểm chuẩn hóa IRT chỉ áp dụng khi có tham số hiệu chuẩn thực tế; hệ thống chỉ báo cáo điểm thô.',
    ],
  },
  HSCA: {
    code: 'HSCA',
    name: 'H-SCA',
    provider: 'Trường Đại học Sư phạm TP.HCM (HCMUE)',
    regulationYear: 2026,
    regulationVersion: 'hsca-2026-v1',
    deliveryModeOfficial: 'COMPUTER_BASED',
    platformDeliveryMode: 'COMPUTER_SIMULATION',
    totalMinutes: 90, // Tiếng Anh 180p (4 kỹ năng)
    totalQuestions: 40, // Ngữ văn 22 câu
    maxRawPoints: 10,
    scaledScoreType: 'SUBJECT_10_SCALE',
    navigationPolicy: 'CONTINUOUS_SCROLL',
    pilotQuestionsAllowed: false,
    sections: [
      { id: 1, title: 'Phần 1. Trắc nghiệm nhiều lựa chọn', questionCount: 20, maxPoints: 5 },
      { id: 2, title: 'Phần 2. Khai thác dữ liệu tổng hợp / Đúng-Sai', questionCount: 10, maxPoints: 2.5 },
      { id: 3, title: 'Phần 3. Trả lời ngắn / Điền đáp số', questionCount: 10, maxPoints: 2.5 },
    ],
    notes: [
      '6 môn độc lập: Toán, Vật lí, Hóa học, Sinh học (90p, 40 câu); Ngữ văn (90p, 22 câu); Tiếng Anh (180p, 4 kỹ năng Nghe-Nói-Đọc-Viết).',
    ],
  },
  THPT: {
    code: 'THPT',
    name: 'THPT',
    provider: 'Bộ Giáo dục và Đào tạo (Chương trình GDPT 2018)',
    regulationYear: 2026,
    regulationVersion: 'thpt-gdpt2018-2026-v1',
    deliveryModeOfficial: 'PAPER_BASED',
    platformDeliveryMode: 'ONLINE_PRACTICE',
    totalMinutes: 90, // Toán 90p, Ngữ văn 120p, các môn tự chọn 50p
    totalQuestions: 22, // Toán 22 câu; Lý/Hóa/Sinh 28 câu; Tiếng Anh 40 câu
    maxRawPoints: 10,
    scaledScoreType: 'SUBJECT_10_SCALE',
    navigationPolicy: 'CONTINUOUS_SCROLL',
    pilotQuestionsAllowed: false,
    sections: [
      { id: 1, title: 'Phần I. Trắc nghiệm nhiều phương án lựa chọn', questionCount: 12, maxPoints: 3 },
      { id: 2, title: 'Phần II. Trắc nghiệm Đúng / Sai (4 ý)', questionCount: 4, maxPoints: 4 },
      { id: 3, title: 'Phần III. Trắc nghiệm trả lời ngắn', questionCount: 6, maxPoints: 3 },
    ],
    notes: [
      '2 môn bắt buộc (Toán, Ngữ văn) + 2 môn tự chọn trong các môn lớp 12.',
      'Đúng/Sai 4 ý chấm theo mức 0,1 / 0,25 / 0,5 / 1,0 điểm. Trả lời ngắn: Toán 0,5đ/câu, môn khác 0,25đ/câu.',
    ],
  },
};

export function getExamBlueprint(code: string): ExamBlueprint | undefined {
  return examBlueprints[code.toUpperCase() as ExamBlueprint['code']];
}


export interface SubjectMatrixRule {
  kind: 'TRUE_FALSE' | 'SINGLE_CHOICE' | 'MATCHING' | 'SHORT_ANSWER' | 'ESSAY';
  count: number;
  pointsPerQuestion: number;
  sectionTitle: string;
}

export interface SubjectMatrixPreset {
  typeCode: string;
  subjectSlug: string;
  minutes: number;
  maxPoints: number;
  standardNote: string;
  rules: SubjectMatrixRule[];
}

export function getSubjectMatrixPreset(typeCode: string, subjectSlug: string): SubjectMatrixPreset {
  const code = typeCode.toUpperCase();
  const slug = subjectSlug.toLowerCase();

  if (code === 'THPT') {
    if (slug.includes('toan')) {
      return {
        typeCode: 'THPT',
        subjectSlug,
        minutes: 90,
        maxPoints: 10,
        standardNote: 'Chuẩn THPT GDPT 2018 — Toán: 12 TN (3đ) + 4 Đúng/Sai (4đ) + 6 Trả lời ngắn (3đ), 90 phút.',
        rules: [
          { kind: 'SINGLE_CHOICE', count: 12, pointsPerQuestion: 0.25, sectionTitle: 'Phần I. Trắc nghiệm 4 lựa chọn' },
          { kind: 'TRUE_FALSE', count: 4, pointsPerQuestion: 1, sectionTitle: 'Phần II. Trắc nghiệm Đúng / Sai' },
          { kind: 'SHORT_ANSWER', count: 6, pointsPerQuestion: 0.5, sectionTitle: 'Phần III. Trả lời ngắn' },
        ],
      };
    }
    if (slug.includes('tieng-anh')) {
      return {
        typeCode: 'THPT',
        subjectSlug,
        minutes: 50,
        maxPoints: 10,
        standardNote: 'Chuẩn THPT GDPT 2018 — Tiếng Anh: 40 câu Trắc nghiệm 4 lựa chọn (10đ), 50 phút.',
        rules: [
          { kind: 'SINGLE_CHOICE', count: 40, pointsPerQuestion: 0.25, sectionTitle: 'Trắc nghiệm 4 lựa chọn' },
        ],
      };
    }
    if (slug.includes('lich-su')) {
      return {
        typeCode: 'THPT',
        subjectSlug,
        minutes: 50,
        maxPoints: 10,
        standardNote: 'Chuẩn THPT GDPT 2018 — Lịch sử: 24 TN (6đ) + 4 Đúng/Sai (4đ), 50 phút.',
        rules: [
          { kind: 'SINGLE_CHOICE', count: 24, pointsPerQuestion: 0.25, sectionTitle: 'Phần I. Trắc nghiệm 4 lựa chọn' },
          { kind: 'TRUE_FALSE', count: 4, pointsPerQuestion: 1, sectionTitle: 'Phần II. Trắc nghiệm Đúng / Sai' },
        ],
      };
    }
    if (slug.includes('ngu-van')) {
      return {
        typeCode: 'THPT',
        subjectSlug,
        minutes: 120,
        maxPoints: 10,
        standardNote: 'Chuẩn THPT GDPT 2018 — Ngữ văn: Đọc hiểu & Viết tự luận (10đ), 120 phút.',
        rules: [
          { kind: 'ESSAY', count: 2, pointsPerQuestion: 5, sectionTitle: 'Tự luận (Đọc hiểu & Viết)' },
        ],
      };
    }
    return {
      typeCode: 'THPT',
      subjectSlug,
      minutes: 50,
      maxPoints: 10,
      standardNote: 'Chuẩn THPT GDPT 2018 — KHTN/Địa lí: 18 TN (4,5đ) + 4 Đúng/Sai (4đ) + 6 Trả lời ngắn (1,5đ), 50 phút.',
      rules: [
        { kind: 'SINGLE_CHOICE', count: 18, pointsPerQuestion: 0.25, sectionTitle: 'Phần I. Trắc nghiệm 4 lựa chọn' },
        { kind: 'TRUE_FALSE', count: 4, pointsPerQuestion: 1, sectionTitle: 'Phần II. Trắc nghiệm Đúng / Sai' },
        { kind: 'SHORT_ANSWER', count: 6, pointsPerQuestion: 0.25, sectionTitle: 'Phần III. Trả lời ngắn' },
      ],
    };
  }

  if (code === 'VACT') {
    return {
      typeCode: 'VACT',
      subjectSlug,
      minutes: 150,
      maxPoints: 1200,
      standardNote: 'Chuẩn V-ACT ĐHQG TP.HCM: 120 câu Trắc nghiệm 4 lựa chọn (1.200đ), 150 phút.',
      rules: [
        { kind: 'SINGLE_CHOICE', count: 120, pointsPerQuestion: 10, sectionTitle: 'Trắc nghiệm 4 lựa chọn' },
      ],
    };
  }

  if (code === 'HSCA') {
    if (slug.includes('tieng-anh')) {
      return {
        typeCode: 'HSCA',
        subjectSlug,
        minutes: 180,
        maxPoints: 10,
        standardNote: 'Chuẩn H-SCA ĐHSP TP.HCM — Tiếng Anh (4 kỹ năng): 60 câu (10đ), 180 phút.',
        rules: [
          { kind: 'SINGLE_CHOICE', count: 40, pointsPerQuestion: 0.15, sectionTitle: 'Phần I. Nghe & Đọc hiểu (Trắc nghiệm)' },
          { kind: 'SHORT_ANSWER', count: 18, pointsPerQuestion: 0.15, sectionTitle: 'Phần II. Điền từ & Đọc điền' },
          { kind: 'ESSAY', count: 2, pointsPerQuestion: 0.65, sectionTitle: 'Phần III. Viết & Nói' },
        ],
      };
    }
    if (slug.includes('ngu-van')) {
      return {
        typeCode: 'HSCA',
        subjectSlug,
        minutes: 90,
        maxPoints: 10,
        standardNote: 'Chuẩn H-SCA ĐHSP TP.HCM — Ngữ văn: 20 TN + 2 Tự luận (10đ), 90 phút.',
        rules: [
          { kind: 'SINGLE_CHOICE', count: 20, pointsPerQuestion: 0.2, sectionTitle: 'Phần I. Trắc nghiệm đọc hiểu' },
          { kind: 'ESSAY', count: 2, pointsPerQuestion: 3, sectionTitle: 'Phần II. Viết tự luận' },
        ],
      };
    }
    return {
      typeCode: 'HSCA',
      subjectSlug,
      minutes: 90,
      maxPoints: 10,
      standardNote: 'Chuẩn H-SCA ĐHSP TP.HCM: 20 TN (5đ) + 10 Đúng/Sai (2,5đ) + 10 Trả lời ngắn (2,5đ), 90 phút.',
      rules: [
        { kind: 'SINGLE_CHOICE', count: 20, pointsPerQuestion: 0.25, sectionTitle: 'Phần I. Trắc nghiệm 4 lựa chọn' },
        { kind: 'TRUE_FALSE', count: 10, pointsPerQuestion: 0.25, sectionTitle: 'Phần II. Đúng / Sai' },
        { kind: 'SHORT_ANSWER', count: 10, pointsPerQuestion: 0.25, sectionTitle: 'Phần III. Trả lời ngắn' },
      ],
    };
  }

  // Default: V-SAT
  if (slug.includes('ngu-van')) {
    return {
      typeCode: 'VSAT',
      subjectSlug,
      minutes: 90,
      maxPoints: 150,
      standardNote: 'Chuẩn V-SAT Ngữ văn: 9 Đúng/Sai (54đ) + 6 TN (36đ) + 1 Ghép cặp (6đ) + 4 Trả lời ngắn (24đ) + 1 Tự luận (30đ) = 21 câu, 150đ, 90 phút.',
      rules: [
        { kind: 'TRUE_FALSE', count: 9, pointsPerQuestion: 6, sectionTitle: 'Phần I. Trắc nghiệm Đúng / Sai' },
        { kind: 'SINGLE_CHOICE', count: 6, pointsPerQuestion: 6, sectionTitle: 'Phần II. Trắc nghiệm 4 lựa chọn' },
        { kind: 'MATCHING', count: 1, pointsPerQuestion: 6, sectionTitle: 'Phần III. Câu hỏi ghép cặp' },
        { kind: 'SHORT_ANSWER', count: 4, pointsPerQuestion: 6, sectionTitle: 'Phần IV. Trả lời ngắn' },
        { kind: 'ESSAY', count: 1, pointsPerQuestion: 30, sectionTitle: 'Phần V. Tự luận' },
      ],
    };
  }

  const isMath = slug === 'toan' || slug.endsWith('-toan');
  return {
    typeCode: 'VSAT',
    subjectSlug,
    minutes: isMath ? 90 : 60,
    maxPoints: 150,
    standardNote: isMath
      ? 'Chuẩn V-SAT Toán: 9 Đúng/Sai (54đ) + 6 TN (36đ) + 5 Ghép cặp (30đ) + 5 Trả lời ngắn (30đ) = 25 câu, 150đ, 90 phút.'
      : 'Chuẩn V-SAT (Lý/Hóa/Sinh/Sử/Địa/Anh): 9 Đúng/Sai (54đ) + 6 TN (36đ) + 5 Ghép cặp (30đ) + 5 Trả lời ngắn (30đ) = 25 câu, 150đ, 60 phút.',
    rules: [
      { kind: 'TRUE_FALSE', count: 9, pointsPerQuestion: 6, sectionTitle: 'Phần I. Trắc nghiệm Đúng / Sai' },
      { kind: 'SINGLE_CHOICE', count: 6, pointsPerQuestion: 6, sectionTitle: 'Phần II. Trắc nghiệm 4 lựa chọn' },
      { kind: 'MATCHING', count: 5, pointsPerQuestion: 6, sectionTitle: 'Phần III. Câu hỏi ghép cặp' },
      { kind: 'SHORT_ANSWER', count: 5, pointsPerQuestion: 6, sectionTitle: 'Phần IV. Trả lời ngắn' },
    ],
  };
}
