import type { AnswerKey, Paper, Question, Subject } from '../../../packages/types/src/index.ts';
type Fact = {
  term: string;
  definition: string;
  wrong: string;
  answer: string;
  alternatives: [string, string, string];
};
const fact = (
  term: string,
  definition: string,
  wrong: string,
  answer: string,
  a: string,
  b: string,
  c: string,
): Fact => ({ term, definition, wrong, answer, alternatives: [a, b, c] });
/** Original introductory exercises. These are not official questions or calibrated test forms. */
export const content: Record<string, Fact[]> = {
  toan: [
    fact('Hàm số y = 2x + 1', 'Hệ số góc bằng 2', 'Hệ số góc bằng 1', '2', '1', '3', '4'),
    fact('Phương trình x + 3 = 7', 'Nghiệm bằng 4', 'Nghiệm bằng 10', '4', '3', '7', '10'),
    fact(
      'Đạo hàm của y = x² tại x = 3',
      'Giá trị đạo hàm bằng 6',
      'Giá trị đạo hàm bằng 9',
      '6',
      '3',
      '9',
      '12',
    ),
    fact(
      'Tích phân từ 0 đến 1 của 2x',
      'Giá trị tích phân bằng 1',
      'Giá trị tích phân bằng 2',
      '1',
      '0',
      '2',
      '4',
    ),
    fact('log₂8', 'Giá trị bằng 3', 'Giá trị bằng 4', '3', '2', '4', '6'),
    fact(
      'Xác suất xuất hiện mặt ngửa khi tung một đồng xu cân đối',
      'Bằng 1/2',
      'Bằng 1',
      '1/2',
      '1/4',
      '1',
      '0',
    ),
    fact('Thể tích khối lập phương cạnh 2', 'Bằng 8', 'Bằng 4', '8', '4', '6', '12'),
    fact('Trung bình cộng của 2, 4, 6', 'Bằng 4', 'Bằng 6', '4', '2', '6', '12'),
    fact('Khoảng cách từ (0;0) đến (3;4)', 'Bằng 5', 'Bằng 7', '5', '3', '4', '7'),
    fact('Số cách chọn 2 phần tử từ 4 phần tử', 'Bằng 6', 'Bằng 8', '6', '4', '8', '12'),
  ],
  'ngu-van': [
    fact(
      'So sánh',
      'Đối chiếu các đối tượng có nét tương đồng',
      'Gọi tên sự vật bằng tên sự vật có quan hệ gần gũi',
      'So sánh',
      'Hoán dụ',
      'Điệp ngữ',
      'Liệt kê',
    ),
    fact(
      'Nhân hóa',
      'Gán đặc điểm của con người cho sự vật',
      'Liệt kê liên tiếp các sự vật',
      'Nhân hóa',
      'Liệt kê',
      'Nói giảm',
      'Đối lập',
    ),
    fact(
      'Điệp ngữ',
      'Lặp lại từ ngữ để nhấn mạnh',
      'Lược bỏ toàn bộ chủ ngữ',
      'Điệp ngữ',
      'Ẩn dụ',
      'Hoán dụ',
      'Câu hỏi tu từ',
    ),
    fact(
      'Luận điểm',
      'Ý kiến chính người viết cần làm sáng tỏ',
      'Chỉ là số trang của văn bản',
      'Luận điểm',
      'Dẫn chứng',
      'Nhan đề',
      'Chú thích',
    ),
    fact(
      'Lí lẽ',
      'Căn cứ lập luận để thuyết phục người đọc',
      'Luôn là một câu thơ có vần',
      'Lí lẽ',
      'Vần thơ',
      'Ngôi kể',
      'Bối cảnh',
    ),
    fact(
      'Dẫn chứng',
      'Sự việc hoặc tư liệu cụ thể hỗ trợ lập luận',
      'Không liên quan đến luận điểm',
      'Dẫn chứng',
      'Đề tài',
      'Thể thơ',
      'Điểm nhìn',
    ),
    fact(
      'Ngôi kể thứ nhất',
      'Người kể có thể xưng tôi',
      'Người kể không bao giờ xuất hiện trong câu chuyện',
      'Ngôi thứ nhất',
      'Ngôi thứ ba',
      'Độc thoại nội tâm',
      'Lời gián tiếp',
    ),
    fact(
      'Thơ tự do',
      'Không bị ràng buộc vào một số tiếng cố định ở mọi dòng',
      'Mọi dòng bắt buộc có đúng bảy tiếng',
      'Thơ tự do',
      'Thơ thất ngôn',
      'Lục bát',
      'Song thất lục bát',
    ),
    fact(
      'Mạch cảm xúc',
      'Diễn biến cảm xúc trong tác phẩm',
      'Danh mục tài liệu tham khảo',
      'Mạch cảm xúc',
      'Mục lục',
      'Chú giải',
      'Thư mục',
    ),
    fact(
      'Thông điệp',
      'Ý nghĩa tác giả muốn gửi gắm',
      'Chỉ là tên nhà xuất bản',
      'Thông điệp',
      'Bìa sách',
      'Số trang',
      'Giá bán',
    ),
  ],
  'tieng-anh': [
    fact(
      'Present simple with she',
      'The verb work takes the form works',
      'The correct form is always work',
      'works',
      'work',
      'working',
      'worked',
    ),
    fact(
      'Past tense of go',
      'The past tense is went',
      'The past tense is goed',
      'went',
      'goes',
      'goed',
      'going',
    ),
    fact(
      'Comparative of good',
      'The comparative form is better',
      'The comparative form is gooder',
      'better',
      'gooder',
      'best',
      'well',
    ),
    fact(
      'Plural of child',
      'The plural form is children',
      'The plural form is childs',
      'children',
      'childs',
      'childes',
      'child',
    ),
    fact(
      'Article before apple',
      'We use an before apple',
      'We use a before apple',
      'an',
      'a',
      'the only',
      'no article ever',
    ),
    fact(
      'Opposite of increase',
      'The opposite is decrease',
      'The opposite is expand',
      'decrease',
      'expand',
      'grow',
      'rise',
    ),
    fact(
      'A person who teaches',
      'This person is a teacher',
      'This person is necessarily a doctor',
      'teacher',
      'doctor',
      'driver',
      'farmer',
    ),
    fact(
      'Yesterday in a completed action',
      'It commonly signals the past simple',
      'It requires the present continuous in every sentence',
      'past simple',
      'present continuous',
      'future simple',
      'present perfect always',
    ),
    fact(
      'A synonym of begin',
      'Start has a similar meaning',
      'Finish has the same meaning',
      'start',
      'finish',
      'stop',
      'end',
    ),
    fact(
      'The preposition in listen to music',
      'We use to after listen',
      'We use at after listen in this phrase',
      'to',
      'at',
      'on',
      'for',
    ),
  ],
  'vat-li': [
    fact('Đơn vị SI của lực', 'Là newton (N)', 'Là joule (J)', 'N', 'J', 'W', 'Pa'),
    fact('Đơn vị SI của năng lượng', 'Là joule (J)', 'Là watt (W)', 'J', 'W', 'N', 'A'),
    fact('Đơn vị SI của công suất', 'Là watt (W)', 'Là volt (V)', 'W', 'V', 'C', 'Ohm'),
    fact(
      'Định luật Ohm cho điện trở thuần',
      'U = IR',
      'U = I/R',
      'U = IR',
      'U = I/R',
      'U = R/I',
      'U = I + R',
    ),
    fact(
      'Chuyển động thẳng đều',
      'Tốc độ không đổi',
      'Gia tốc luôn khác không',
      'Tốc độ không đổi',
      'Tốc độ tăng đều',
      'Tốc độ giảm đều',
      'Vận tốc đổi hướng liên tục',
    ),
    fact(
      'Sóng âm trong chân không',
      'Không truyền được',
      'Truyền nhanh hơn trong không khí',
      'Không truyền được',
      '340 m/s',
      '300000 km/s',
      '1500 m/s',
    ),
    fact(
      'Điện tích cùng dấu',
      'Đẩy nhau',
      'Hút nhau',
      'Đẩy nhau',
      'Hút nhau',
      'Không tương tác',
      'Luôn trung hòa',
    ),
    fact(
      'Tần số',
      'Số dao động trong một giây',
      'Thời gian của một dao động',
      'Số dao động trong một giây',
      'Chu kì',
      'Biên độ',
      'Pha ban đầu',
    ),
    fact('Đơn vị SI của dòng điện', 'Là ampere (A)', 'Là coulomb (C)', 'A', 'C', 'V', 'W'),
    fact(
      'Bức xạ ánh sáng trong chân không',
      'Có thể truyền trong chân không',
      'Cần môi trường vật chất để truyền',
      'Có thể truyền',
      'Không thể truyền',
      'Chỉ truyền qua nước',
      'Chỉ truyền qua kim loại',
    ),
  ],
  'hoa-hoc': [
    fact('Số proton của carbon', 'Bằng 6', 'Bằng 12', '6', '12', '8', '14'),
    fact('Số proton của oxygen', 'Bằng 8', 'Bằng 16', '8', '16', '6', '10'),
    fact('Công thức của nước', 'Là H₂O', 'Là CO₂', 'H₂O', 'CO₂', 'O₂', 'H₂'),
    fact('pH của dung dịch trung tính ở 25°C', 'Bằng 7', 'Bằng 1', '7', '1', '14', '0'),
    fact(
      'Liên kết ion',
      'Hình thành chủ yếu do lực hút giữa các ion trái dấu',
      'Chỉ là sự dùng chung cặp electron giữa hai nguyên tử giống nhau',
      'Lực hút giữa ion trái dấu',
      'Lực đẩy giữa ion',
      'Liên kết hydrogen',
      'Tương tác hấp dẫn',
    ),
    fact(
      'Khí sinh ra khi acid tác dụng carbonate',
      'Là carbon dioxide',
      'Là nitrogen',
      'CO₂',
      'N₂',
      'O₂',
      'Cl₂',
    ),
    fact('Số oxi hóa của O trong H₂O', 'Bằng −2', 'Bằng +2', '-2', '2', '0', '-1'),
    fact(
      'Dung dịch NaOH',
      'Có tính base',
      'Có tính acid mạnh',
      'Base',
      'Acid',
      'Trung tính',
      'Muối acid',
    ),
    fact(
      'Chất xúc tác',
      'Làm thay đổi tốc độ phản ứng',
      'Luôn làm thay đổi hằng số cân bằng ở cùng nhiệt độ',
      'Tốc độ phản ứng',
      'Khối lượng sản phẩm theo định luật bảo toàn',
      'Số proton',
      'Bản chất nguyên tố',
    ),
    fact('Kí hiệu của sodium', 'Là Na', 'Là S', 'Na', 'S', 'N', 'K'),
  ],
  'sinh-hoc': [
    fact(
      'Đơn vị cơ bản cấu tạo cơ thể sống',
      'Là tế bào',
      'Là nguyên tử duy nhất',
      'Tế bào',
      'Mô',
      'Cơ quan',
      'Hệ cơ quan',
    ),
    fact(
      'Bào quan quang hợp ở thực vật',
      'Là lục lạp',
      'Là ribosome',
      'Lục lạp',
      'Ribosome',
      'Lysosome',
      'Trung thể',
    ),
    fact(
      'Bào quan tổng hợp protein',
      'Là ribosome',
      'Là không bào',
      'Ribosome',
      'Không bào',
      'Lục lạp',
      'Màng tế bào',
    ),
    fact(
      'Base đặc trưng của RNA so với DNA',
      'Là uracil',
      'Là thymine',
      'Uracil',
      'Thymine',
      'Adenine',
      'Guanine',
    ),
    fact(
      'Số nhiễm sắc thể của tế bào sinh dưỡng người bình thường',
      'Bằng 46',
      'Bằng 23',
      '46',
      '23',
      '44',
      '48',
    ),
    fact(
      'Quá trình tạo giao tử ở cơ thể lưỡng bội',
      'Có giảm phân',
      'Chỉ có nhân đôi DNA, không có phân bào',
      'Giảm phân',
      'Chỉ nguyên phân',
      'Dịch mã',
      'Phiên mã',
    ),
    fact(
      'Enzyme',
      'Có tính đặc hiệu',
      'Hoạt động như nhau ở mọi nhiệt độ',
      'Tính đặc hiệu',
      'Không có cấu trúc',
      'Không bị ảnh hưởng bởi pH',
      'Luôn là lipid',
    ),
    fact(
      'Hệ sinh thái',
      'Gồm quần xã và môi trường sống của quần xã',
      'Chỉ gồm các loài động vật',
      'Quần xã và môi trường',
      'Chỉ động vật',
      'Chỉ thực vật',
      'Chỉ đất',
    ),
    fact(
      'Sinh vật sản xuất',
      'Có thể tổng hợp chất hữu cơ từ chất vô cơ',
      'Luôn ăn thịt',
      'Tự dưỡng',
      'Ăn thịt',
      'Kí sinh bắt buộc',
      'Phân giải duy nhất',
    ),
    fact(
      'Adenine trong DNA mạch kép',
      'Bắt cặp với thymine',
      'Bắt cặp với cytosine',
      'Thymine',
      'Cytosine',
      'Uracil',
      'Adenine',
    ),
  ],
  'lich-su': [
    fact(
      'Năm thành lập Đảng Cộng sản Việt Nam',
      'Là năm 1930',
      'Là năm 1945',
      '1930',
      '1945',
      '1911',
      '1954',
    ),
    fact(
      'Năm Cách mạng tháng Tám thành công',
      'Là năm 1945',
      'Là năm 1930',
      '1945',
      '1930',
      '1954',
      '1975',
    ),
    fact(
      'Ngày Quốc khánh Việt Nam',
      'Là ngày 2 tháng 9',
      'Là ngày 30 tháng 4',
      '2/9',
      '30/4',
      '19/5',
      '3/2',
    ),
    fact(
      'Năm Chiến thắng Điện Biên Phủ',
      'Là năm 1954',
      'Là năm 1975',
      '1954',
      '1945',
      '1975',
      '1968',
    ),
    fact(
      'Năm giải phóng miền Nam, thống nhất đất nước',
      'Là năm 1975',
      'Là năm 1986',
      '1975',
      '1954',
      '1986',
      '1945',
    ),
    fact(
      'Năm bắt đầu công cuộc Đổi mới ở Việt Nam',
      'Là năm 1986',
      'Là năm 1995',
      '1986',
      '1975',
      '1995',
      '2000',
    ),
    fact(
      'Năm Việt Nam gia nhập ASEAN',
      'Là năm 1995',
      'Là năm 2007',
      '1995',
      '2007',
      '1986',
      '1977',
    ),
    fact(
      'Năm Liên hợp quốc thành lập',
      'Là năm 1945',
      'Là năm 1919',
      '1945',
      '1919',
      '1939',
      '1991',
    ),
    fact(
      'Năm Việt Nam gia nhập Liên hợp quốc',
      'Là năm 1977',
      'Là năm 1945',
      '1977',
      '1945',
      '1995',
      '2007',
    ),
    fact(
      'Năm kết thúc Chiến tranh thế giới thứ hai',
      'Là năm 1945',
      'Là năm 1918',
      '1945',
      '1918',
      '1939',
      '1954',
    ),
  ],
  'dia-li': [
    fact(
      'Hướng chuyển động tự quay của Trái Đất',
      'Từ tây sang đông',
      'Từ đông sang tây',
      'Tây sang đông',
      'Đông sang tây',
      'Bắc xuống nam',
      'Nam lên bắc',
    ),
    fact('Xích đạo', 'Có vĩ độ 0°', 'Có vĩ độ 90°', '0', '90', '180', '45'),
    fact(
      'Vĩ tuyến Bắc Cực',
      'Nằm ở bán cầu Bắc',
      'Nằm ở bán cầu Nam',
      'Bán cầu Bắc',
      'Bán cầu Nam',
      'Trên xích đạo',
      'Không xác định',
    ),
    fact(
      'Đường đồng mức',
      'Nối các điểm có cùng độ cao',
      'Nối các điểm có cùng lượng mưa',
      'Độ cao',
      'Lượng mưa',
      'Nhiệt độ',
      'Dân số',
    ),
    fact(
      'Biểu đồ tròn',
      'Thường dùng thể hiện cơ cấu',
      'Chỉ dùng thể hiện đường đi của bão',
      'Cơ cấu',
      'Đường đi của bão',
      'Địa hình chi tiết',
      'Hướng gió',
    ),
    fact(
      'Mật độ dân số',
      'Dân số chia cho diện tích',
      'Diện tích chia cho dân số',
      'Dân số / diện tích',
      'Diện tích / dân số',
      'Dân số × diện tích',
      'Dân số + diện tích',
    ),
    fact(
      'Khí hậu Việt Nam',
      'Mang tính chất nhiệt đới ẩm gió mùa',
      'Mang tính chất hàn đới quanh năm',
      'Nhiệt đới ẩm gió mùa',
      'Hàn đới',
      'Hoang mạc',
      'Địa trung hải điển hình',
    ),
    fact(
      'Đồng bằng sông Cửu Long',
      'Do phù sa hệ thống sông Mekong bồi tụ',
      'Do duy nhất hoạt động núi lửa hình thành',
      'Mekong',
      'Sông Hồng',
      'Sông Mã',
      'Sông Cả',
    ),
    fact(
      'Tỉ lệ bản đồ 1:100000',
      '1 cm trên bản đồ ứng với 1 km thực tế',
      '1 cm trên bản đồ ứng với 100 km thực tế',
      '1',
      '10',
      '100',
      '1000',
    ),
    fact(
      'Nguồn năng lượng tái tạo',
      'Bao gồm năng lượng mặt trời',
      'Chỉ bao gồm than đá',
      'Mặt trời',
      'Than đá',
      'Dầu mỏ',
      'Khí tự nhiên',
    ),
  ],
};
export function makePaper(
  subject: Subject,
  facts = content[subject.slug],
): { paper: Paper; key: AnswerKey } {
  if (!facts || facts.length < 10) throw new Error('Missing authored fixture');
  const questions: Question[] = [],
    key: AnswerKey = {};
  const add = (q: Omit<Question, 'id' | 'number'>, value: AnswerKey[string]) => {
    const number = questions.length + 1,
      id = `${subject.slug}-q${number}`;
    questions.push({ ...q, id, number });
    key[id] = value;
  };
  for (let n = 0; n < 9; n++) {
    const statements = Array.from({ length: 4 }, (_, i) => {
      const f = facts[(n + i) % facts.length]!;
      return { text: `${f.term}: ${i % 2 === 0 ? f.definition : f.wrong}.` };
    });
    add(
      {
        kind: 'TRUE_FALSE',
        section: 1,
        prompt: {
          text: `Xét các nhận định trong nhóm kiến thức ${n + 1}. Chọn Đúng hoặc Sai cho từng ý.`,
        },
        statements,
        maxPoints: 6,
      },
      {
        value: [true, false, true, false],
        explanation: 'Đối chiếu định nghĩa và các dữ kiện cơ bản trong từng nhận định.',
      },
    );
  }
  for (let n = 0; n < 6; n++) {
    const f = facts[n]!;
    const opts = [f.answer, ...f.alternatives];
    const rotate = n % 4;
    const ordered = [...opts.slice(rotate), ...opts.slice(0, rotate)];
    add(
      {
        kind: 'SINGLE_CHOICE',
        section: 2,
        groupId: n < 3 ? 'reading-1' : 'reading-2',
        prompt: { text: `${f.term}: phương án nào phù hợp?` },
        options: ordered.map((text, i) => ({ id: String.fromCharCode(65 + i), content: { text } })),
        maxPoints: 6,
      },
      { value: String.fromCharCode(65 + ordered.indexOf(f.answer)), explanation: f.definition },
    );
  }
  for (let n = 0; n < 5; n++) {
    const entries = Array.from({ length: 5 }, (_, i) => facts[(n + i) % facts.length]!);
    const ordered = [...entries].reverse();
    add(
      {
        kind: 'MATCHING',
        section: 3,
        prompt: { text: `Ghép thuật ngữ hoặc dữ kiện với nhận định tương ứng (nhóm ${n + 1}).` },
        items: entries.slice(0, 4).map((f) => ({ text: f.term })),
        options: ordered.map((f, i) => ({
          id: String.fromCharCode(65 + i),
          content: { text: f.definition },
        })),
        maxPoints: 6,
      },
      {
        value: entries.slice(0, 4).map((f) => String.fromCharCode(65 + ordered.indexOf(f))),
        explanation: 'Ghép theo đúng định nghĩa hoặc tính chất của từng thuật ngữ.',
      },
    );
  }
  if (subject.slug === 'ngu-van')
    add(
      {
        kind: 'ESSAY',
        section: 4,
        prompt: {
          text: 'Hãy viết một đoạn văn khoảng 200 chữ bàn về cách người trẻ sử dụng công cụ số để hỗ trợ học tập và giữ gìn năng lực tư duy độc lập.',
        },
        input: { kind: 'TEXT', maxLength: 20000 },
        maxPoints: 30,
      },
      {
        value: null,
        explanation:
          'Chấm thủ công theo nội dung, lập luận, dẫn chứng và diễn đạt. Không có điểm tổng khi chưa chấm.',
      },
    );
  else
    for (let n = 0; n < 5; n++) {
      const f = facts[n + 3]!;
      add(
        {
          kind: 'SHORT_ANSWER',
          section: 4,
          prompt: { text: `${f.term}: điền giá trị hoặc thuật ngữ phù hợp.` },
          input: { kind: 'TEXT', maxLength: 200 },
          maxPoints: 6,
        },
        {
          value: f.answer,
          accepted: [f.answer],
          normalization: /^[\d+\-/.]+$/.test(f.answer) ? 'NUMBER' : 'TEXT',
          explanation: f.definition,
        },
      );
    }
  const titles = ['PHẦN I:', 'PHẦN II:', 'PHẦN III:', 'PHẦN IV:'];
  const instructions = [
    'Từ câu 1 đến 9, chọn Đúng hoặc Sai cho mỗi mệnh đề.',
    'Từ câu hỏi 10 đến 15, thí sinh chọn phương án đúng trong 4 phương án A, B, C, D đã cho.',
    'Từ câu 16 đến 20, ghép các ý với phương án phù hợp.',
    subject.slug === 'ngu-van'
      ? 'Câu hỏi 21, thí sinh viết bài tự luận.'
      : 'Từ câu 21 đến 25, nhập câu trả lời ngắn.',
  ];
  const paper: Paper = {
    questions,
    sections: titles.map((title, i) => ({
      id: i + 1,
      title,
      instruction: instructions[i]!,
      maxPoints: [54, 36, 30, 30][i]!,
    })),
    passages: [
      {
        id: 'reading-1',
        instruction: 'Thí sinh dùng ngữ liệu và trả lời từ câu 10 đến câu 12.',
        content: {
          text:
            subject.slug === 'ngu-van'
              ? 'Mỗi sáng mở trang vở\nTa gặp một chân trời\nCâu hỏi như hạt nhỏ\nĐợi nảy mầm trong tôi.\n\nChậm thôi, đừng vội bước\nQua điều chưa hiểu sâu\nMột lời thưa thành thật\nMở đường cho ngày sau.\n\nTa học từ trang sách\nTừ cuộc sống quanh mình\nGiữ lòng luôn rộng mở\nVà suy nghĩ phân minh.'
              : facts
                  .slice(0, 3)
                  .map((f) => `${f.term}: ${f.definition}.`)
                  .join('\n\n'),
        },
        citation:
          'Ngữ liệu tự biên soạn để làm quen thao tác. Các câu hỏi minh họa kiểm tra thuật ngữ liên quan.',
      },
      {
        id: 'reading-2',
        instruction: 'Thí sinh dùng ngữ liệu và trả lời từ câu 13 đến câu 15.',
        content: {
          text: facts
            .slice(3, 6)
            .map((f) => `${f.term}: ${f.definition}.`)
            .join('\n\n'),
        },
        citation: 'Ngữ liệu tự biên soạn.',
      },
    ],
  };
  if (subject.slug === 'toan') paper.questions[0]!.prompt.formula = 'f(x)=2x+1';
  return { paper, key };
}
