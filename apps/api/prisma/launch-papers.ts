import type { AnswerKey, Paper, Question } from '../../../packages/types/src/index.ts';
import { additionalPapers } from './additional-papers.ts';

// Original practice material. Keep this module on the server; it contains answer keys.
function author(slug: string) {
  const questions: Question[] = [];
  const key: AnswerKey = {};
  const add = (q: Omit<Question, 'id' | 'number'>, solution: AnswerKey[string]) => {
    const number = questions.length + 1;
    const id = `${slug}-launch-q${number}`;
    questions.push({ ...q, id, number });
    key[id] = solution;
  };
  return {
    questions,
    key,
    tf(text: string, statements: string[], values: boolean[], explanation: string) {
      add(
        {
          kind: 'TRUE_FALSE',
          section: 1,
          prompt: { text },
          statements: statements.map((text) => ({ text })),
          maxPoints: 6,
        },
        { value: values, explanation },
      );
    },
    mc(text: string, options: string[], value: string, explanation: string, groupId: string) {
      add(
        {
          kind: 'SINGLE_CHOICE',
          section: 2,
          groupId,
          prompt: { text },
          options: options.map((text, i) => ({
            id: String.fromCharCode(65 + i),
            content: { text },
          })),
          maxPoints: 6,
        },
        { value, explanation },
      );
    },
    match(text: string, items: string[], options: string[], value: string[], explanation: string) {
      add(
        {
          kind: 'MATCHING',
          section: 3,
          prompt: { text },
          items: items.map((text) => ({ text })),
          options: options.map((text, i) => ({
            id: String.fromCharCode(65 + i),
            content: { text },
          })),
          maxPoints: 6,
        },
        { value, explanation },
      );
    },
    short(text: string, value: string, explanation: string) {
      add(
        {
          kind: 'SHORT_ANSWER',
          section: 4,
          prompt: { text },
          input: { kind: 'NUMBER', maxLength: 20 },
          maxPoints: 6,
        },
        { value, normalization: 'NUMBER', explanation },
      );
    },
    essay(text: string) {
      add(
        {
          kind: 'ESSAY',
          section: 4,
          prompt: { text },
          input: { kind: 'TEXT', maxLength: 20000 },
          maxPoints: 30,
        },
        {
          value: null,
          explanation:
            'Chấm tay tối đa 30 điểm: xác định vấn đề 3; triển khai lí lẽ và dẫn chứng 15; tính chủ động, khả thi của giải pháp 6; diễn đạt và liên kết 6. Chấp nhận các quan điểm khác nhau nếu có lập luận hợp lí, không áp đặt văn mẫu.',
        },
      );
    },
  };
}
function sections(essay: boolean): Paper['sections'] {
  return [
    {
      id: 1,
      title: 'PHẦN I:',
      instruction: 'Từ câu 1 đến câu 9, chọn Đúng hoặc Sai cho từng mệnh đề.',
      maxPoints: 54,
    },
    {
      id: 2,
      title: 'PHẦN II:',
      instruction: 'Từ câu 10 đến câu 15, chọn một phương án đúng trong bốn phương án A, B, C, D.',
      maxPoints: 36,
    },
    {
      id: 3,
      title: 'PHẦN III:',
      instruction: 'Từ câu 16 đến câu 20, ghép từng ý với phương án phù hợp.',
      maxPoints: 30,
    },
    {
      id: 4,
      title: 'PHẦN IV:',
      instruction: essay
        ? 'Câu 21, viết đoạn văn nghị luận khoảng 200 chữ.'
        : 'Từ câu 21 đến câu 25, nhập câu trả lời bằng số.',
      maxPoints: 30,
    },
  ];
}

function literature() {
  const a = author('ngu-van');
  a.tf(
    'Đọc đoạn văn tự biên soạn: “Tôi trở lại bến sông sau mười năm. Bà vẫn ngồi bên hiên, đôi bàn tay lần những đường chỉ cũ. Tiếng mái chèo khua làm buổi chiều như chậm lại.”',
    [
      'Người kể chuyện xưng “tôi”.',
      'Đoạn văn xác định chính xác năm dương lịch người kể trở về.',
      'Chi tiết bàn tay của bà gợi dấu vết thời gian và sự thân thuộc.',
      'Câu cuối khẳng định thời gian vật lí thực sự ngừng trôi.',
    ],
    [true, false, true, false],
    'Ngôi thứ nhất; “sau mười năm” là khoảng thời gian, không phải năm cụ thể. Cảm giác chiều chậm lại mang tính chủ quan.',
  );
  a.tf(
    'Đọc bốn dòng thơ tự biên soạn:\nGió gõ cửa căn phòng\nTrang vở nghiêng nghe ngóng\nMột câu hỏi vừa lên\nĐã làm chiều thêm rộng.',
    [
      '“Gió gõ cửa” sử dụng nhân hóa.',
      'Bốn dòng thơ đều có bảy tiếng.',
      'Hình ảnh câu hỏi gợi sự mở rộng nhận thức.',
      'Giọng thơ chủ yếu là lời lên án gay gắt.',
    ],
    [true, false, true, false],
    'Mỗi dòng có năm tiếng. Các hành động của người được gán cho gió và trang vở; giọng thơ nhẹ, gợi khám phá.',
  );
  a.tf(
    'Đọc đoạn nghị luận tự biên soạn: “Biết lắng nghe không có nghĩa là bỏ ý kiến của mình. Khi hiểu lí do của người khác, ta có thêm căn cứ để đồng tình hoặc phản biện. Một cuộc đối thoại có ích bắt đầu từ sự tôn trọng.”',
    [
      'Vấn đề trung tâm là ý nghĩa của lắng nghe trong đối thoại.',
      'Tác giả yêu cầu luôn đồng tình với người đối thoại.',
      'Câu thứ hai cung cấp lí lẽ cho quan điểm.',
      'Đoạn văn sử dụng số liệu thống kê làm bằng chứng.',
    ],
    [true, false, true, false],
    'Lắng nghe giúp phản biện có căn cứ; đoạn văn có lí lẽ nhưng không nêu số liệu.',
  );
  a.tf(
    'Đọc đoạn tự biên soạn: “Mưa chưa dứt. Ngoài hiên, chiếc áo của cha vẫn nhỏ từng giọt. Tôi đặt thêm một bát cơm rồi nhìn con đường đất.”',
    [
      'Đoạn văn có những câu ngắn tạo nhịp chậm.',
      'Người cha đã trực tiếp cất lời trong đoạn trích.',
      'Bát cơm được đặt thêm có thể gợi sự chờ đợi.',
      'Đoạn trích cho biết chắc chắn người cha không trở về.',
    ],
    [true, false, true, false],
    'Văn bản không có lời nói của cha và không xác định kết thúc. Chi tiết bát cơm cùng cái nhìn ra đường gợi mong chờ.',
  );
  a.tf(
    'Xét câu văn tự biên soạn: “Sách là những cánh cửa; mở một trang, ta gặp một lối đi.”',
    [
      '“Cánh cửa” là hình ảnh ẩn dụ về cơ hội khám phá.',
      'Câu văn chỉ nhằm hướng dẫn cách đóng cửa phòng.',
      'Hai vế được liên kết bằng trường nghĩa mở ra, đi tới.',
      'Có thể hiểu sách giúp người đọc tiếp cận những hiểu biết mới.',
    ],
    [true, false, true, true],
    'Cánh cửa và lối đi được dùng theo nghĩa chuyển, làm nổi bật khả năng mở rộng hiểu biết của sách.',
  );
  a.tf(
    'Đọc đoạn tự biên soạn: “Có bạn cho rằng chỉ cần đọc bản tóm tắt là đủ. Quả thật, bản tóm tắt giúp nắm cốt truyện nhanh. Tuy nhiên, nhịp điệu câu chữ và những khoảng lặng của nhân vật thường chỉ hiện ra khi ta đọc toàn văn.”',
    [
      'Đoạn văn phủ nhận mọi ích lợi của bản tóm tắt.',
      'Từ “Tuy nhiên” báo hiệu sự chuyển hướng lập luận.',
      'Người viết phân biệt nắm cốt truyện với trải nghiệm đọc.',
      'Đoạn văn kết luận mọi tác phẩm có cùng một phong cách.',
    ],
    [false, true, true, false],
    'Người viết thừa nhận ích lợi rồi chỉ ra giới hạn của tóm tắt; không đồng nhất phong cách tác phẩm.',
  );
  a.tf(
    'Đọc lời thoại tự biên soạn:\n— Cậu có sợ sai không?\n— Có. Nhưng nếu không thử, tớ sẽ chẳng biết mình thiếu điều gì.',
    [
      'Dấu gạch đầu dòng đánh dấu lời đối thoại.',
      'Nhân vật khẳng định bản thân không bao giờ sợ sai.',
      'Lời đáp thể hiện thái độ sẵn sàng học từ trải nghiệm.',
      'Từ “Nhưng” thể hiện quan hệ bổ sung hoàn toàn tương đồng.',
    ],
    [true, false, true, false],
    'Nhân vật thừa nhận sợ nhưng vẫn thử; “nhưng” biểu thị sự tương phản.',
  );
  a.tf(
    'Đọc hai câu tự biên soạn: “Con đường hôm nay đông hơn. Con đường hôm qua vẫn ở trong kí ức mẹ.”',
    [
      '“Con đường” được lặp lại ở đầu hai câu.',
      'Hai mốc hôm nay và hôm qua tạo thế đối chiếu.',
      'Câu thứ hai có thể gợi một không gian được lưu giữ trong kí ức.',
      'Hai câu chứa dẫn chứng bằng số liệu dân số.',
    ],
    [true, true, true, false],
    'Điệp ngữ và đối chiếu thời gian nối cảnh hiện tại với kí ức; không có số liệu.',
  );
  a.tf(
    'Đọc đoạn tự biên soạn: “Đừng vội chia sẻ một tin chỉ vì nó khiến ta xúc động. Hãy tìm nguồn gốc, đối chiếu thông tin và nghĩ tới người có thể bị ảnh hưởng. Sự cẩn trọng cũng là một cách tôn trọng người khác.”',
    [
      'Đoạn văn khuyên chia sẻ ngay mọi tin gây xúc động.',
      'Ba hành động tìm nguồn, đối chiếu, suy xét tạo phép liệt kê.',
      'Đối tượng bàn luận là trách nhiệm khi chia sẻ thông tin.',
      'Thông điệp có thể áp dụng trong giao tiếp trên mạng.',
    ],
    [false, true, true, true],
    'Đoạn văn khuyên kiểm chứng trước khi chia sẻ và cân nhắc tác động đối với người khác.',
  );
  a.mc(
    'Thể thơ phù hợp nhất với ngữ liệu là gì?',
    ['Lục bát', 'Thơ tự do', 'Thất ngôn bát cú', 'Song thất lục bát'],
    'B',
    'Số tiếng ở các dòng không cố định, không theo cấu trúc lục bát hay luật thơ được nêu.',
    'van-poem',
  );
  a.mc(
    'Hình ảnh “một chiếc cầu bằng lời hỏi” chủ yếu gợi điều gì?',
    [
      'Việc xây cầu giao thông',
      'Sự ngăn cách giữa các thế hệ',
      'Khả năng kết nối nhờ chủ động tìm hiểu',
      'Sự vô ích của mọi câu hỏi',
    ],
    'C',
    'Câu hỏi nối người trẻ với kí ức của bà, tạo sự thấu hiểu.',
    'van-poem',
  );
  a.mc(
    'Sự thay đổi của nhân vật “con” được thể hiện rõ nhất qua hành động nào?',
    [
      'Ngồi xuống để nghe bà kể',
      'Rời đi vì bận',
      'Cất hết ảnh vào kho',
      'Tranh luận để phủ nhận kí ức',
    ],
    'A',
    'Ngồi xuống lắng nghe cho thấy nhân vật dành thời gian tiếp nhận câu chuyện của bà.',
    'van-poem',
  );
  a.mc(
    'Luận điểm chính của đoạn nghị luận là gì?',
    [
      'Mọi bất đồng đều có hại',
      'Chỉ người nói to mới có lí',
      'Nên bỏ qua lí lẽ của người khác',
      'Đối thoại cần lắng nghe và kiểm tra căn cứ',
    ],
    'D',
    'Toàn đoạn triển khai cách đối thoại dựa vào lắng nghe và chứng cứ.',
    'van-argument',
  );
  a.mc(
    'Vai trò của ví dụ nhóm học sinh trong đoạn văn là gì?',
    [
      'Thay thế toàn bộ luận điểm',
      'Minh họa hiệu quả của việc kiểm tra căn cứ',
      'Chứng minh mọi ý kiến đều đúng',
      'Chuyển chủ đề sang thể thao',
    ],
    'B',
    'Ví dụ cho thấy kiểm tra nguồn giúp nhóm tìm ra phương án có căn cứ.',
    'van-argument',
  );
  a.mc(
    'Nhan đề nào bao quát nội dung đoạn nghị luận?',
    [
      'Nói để thắng bằng mọi giá',
      'Im lặng trong mọi hoàn cảnh',
      'Đối thoại từ sự tôn trọng',
      'Những con số không cần kiểm chứng',
    ],
    'C',
    'Nhan đề thể hiện cả thái độ tôn trọng và phương pháp đối thoại được đề xuất.',
    'van-argument',
  );
  a.match(
    'Ghép khái niệm với cách diễn đạt tương ứng.',
    ['So sánh', 'Nhân hóa', 'Điệp ngữ', 'Liệt kê'],
    [
      '“Nắng chạy qua sân.”',
      '“Đọc để biết, đọc để hiểu.”',
      '“Tiếng suối trong như tiếng hát.”',
      '“Bút, vở, sách nằm trên bàn.”',
      '“Anh ấy đã đi xa.”',
    ],
    ['C', 'A', 'B', 'D'],
    'So sánh có từ “như”; nhân hóa gán hành động chạy cho nắng; điệp lặp “đọc”; liệt kê các đồ vật.',
  );
  a.match(
    'Ghép thành phần lập luận với chức năng.',
    ['Luận đề', 'Luận điểm', 'Lí lẽ', 'Bằng chứng'],
    [
      'Căn cứ được phân tích để thuyết phục',
      'Sự việc hoặc tư liệu cụ thể hỗ trợ lập luận',
      'Vấn đề trung tâm được bàn luận',
      'Ý kiến chính làm sáng tỏ vấn đề',
      'Tên nơi xuất bản',
    ],
    ['C', 'D', 'A', 'B'],
    'Luận đề là vấn đề chung; luận điểm là ý kiến triển khai; lí lẽ là căn cứ lập luận; bằng chứng là tư liệu cụ thể.',
  );
  a.match(
    'Ghép dấu hiệu trong văn bản tự sự với khái niệm.',
    [
      'Người kể xưng “tôi”',
      'Lời nhân vật trao đổi trực tiếp',
      'Chuỗi biến cố được tổ chức',
      'Hoàn cảnh về nơi chốn, thời gian',
    ],
    ['Bối cảnh', 'Cốt truyện', 'Ngôi kể thứ nhất', 'Đối thoại', 'Vần chân'],
    ['C', 'D', 'B', 'A'],
    'Mỗi dấu hiệu tương ứng với ngôi kể, hình thức lời nói, tổ chức sự kiện và bối cảnh.',
  );
  a.match(
    'Ghép quan hệ nghĩa với từ nối phù hợp trong các trường hợp điển hình.',
    ['Nêu nguyên nhân', 'Nêu kết quả', 'Nêu tương phản', 'Nêu điều kiện'],
    ['Tuy nhiên', 'Nếu', 'Bởi vì', 'Do đó', 'Chẳng hạn'],
    ['C', 'D', 'A', 'B'],
    'Bởi vì chỉ nguyên nhân; do đó chỉ kết quả; tuy nhiên chỉ tương phản; nếu mở điều kiện.',
  );
  a.match(
    'Ghép thao tác đọc với mục đích trực tiếp.',
    [
      'Xác định từ khóa lặp lại',
      'Đối chiếu chi tiết trước và sau',
      'Kiểm tra xuất xứ tư liệu',
      'Phân tích hình ảnh theo ngữ cảnh',
    ],
    [
      'Đánh giá độ tin cậy của nguồn',
      'Nhận ra biến chuyển của nhân vật',
      'Tìm vấn đề được nhấn mạnh',
      'Làm rõ ý nghĩa biểu đạt',
      'Đếm số trang bìa',
    ],
    ['C', 'B', 'A', 'D'],
    'Các thao tác lần lượt hỗ trợ nhận diện trọng tâm, diễn biến, độ tin cậy và ý nghĩa.',
  );
  a.essay(
    'Hãy viết một đoạn văn khoảng 200 chữ bàn về cách người trẻ duy trì thói quen đọc sâu trong môi trường có nhiều thông tin ngắn và liên tục.',
  );
  const paper: Paper = {
    questions: a.questions,
    sections: sections(true),
    passages: [
      {
        id: 'van-poem',
        instruction: 'Đọc ngữ liệu và trả lời câu 10 đến câu 12.',
        content: {
          text: 'Bà mở hộp ảnh cũ\nMột mùa xa trở về\nCon đang vội\nBỗng ngồi xuống bên hè.\n\nGiữa hai người\nMột chiếc cầu bằng lời hỏi\nBà kể chậm\nCon nghe dài thêm buổi tối.',
        },
        citation: 'Ngữ liệu tự biên soạn cho đề luyện tập, 27/11/2026.',
      },
      {
        id: 'van-argument',
        instruction: 'Đọc ngữ liệu và trả lời câu 13 đến câu 15.',
        content: {
          text: 'Đối thoại không chỉ là chờ tới lượt mình nói. Người tham gia cần nghe hết ý kiến, hỏi rõ điều chưa hiểu và kiểm tra những căn cứ được đưa ra. Tôn trọng người khác không buộc ta từ bỏ quyền phản biện.\n\nTrong một nhóm học tập, hai bạn đề xuất hai đáp án khác nhau. Thay vì bỏ phiếu theo cảm tình, cả nhóm tìm lại nguồn dữ kiện, chỉ ra giả thiết bị bỏ sót rồi thống nhất cách giải. Bất đồng đã trở thành cơ hội để hiểu vấn đề kĩ hơn.\n\nKhi mục tiêu là cùng tìm lời giải, mỗi người có thể sửa ý kiến mà vẫn giữ được sự tự trọng. Điều cần bảo vệ là chất lượng lập luận, không phải mong muốn luôn đúng.',
        },
        citation: 'Ngữ liệu tự biên soạn cho đề luyện tập, 27/11/2026.',
      },
    ],
  };
  return {
    slug: 'ngu-van',
    title: 'Ngữ văn – Đề luyện V-SAT tự biên soạn 01',
    minutes: 90,
    paper,
    key: a.key,
  };
}

function history() {
  const a = author('lich-su');
  a.tf(
    'Xét các nhận định về Cách mạng tháng Tám và sự ra đời của nước Việt Nam Dân chủ Cộng hòa.',
    [
      'Cách mạng tháng Tám giành chính quyền trong năm 1945.',
      'Tuyên ngôn Độc lập được đọc tại Hà Nội ngày 2/9/1945.',
      'Nhà nước ra đời năm 1945 mang tên Cộng hòa xã hội chủ nghĩa Việt Nam.',
      'Thắng lợi này gắn với việc nhân dân giành chính quyền.',
    ],
    [true, true, false, true],
    'Năm 1945 thành lập nước Việt Nam Dân chủ Cộng hòa; tên Cộng hòa xã hội chủ nghĩa Việt Nam được xác lập năm 1976.',
  );
  a.tf(
    'Xét các nhận định về chiến dịch Điện Biên Phủ năm 1954.',
    [
      'Chiến dịch kết thúc thắng lợi ngày 7/5/1954.',
      'Địa điểm chiến dịch thuộc miền Nam Việt Nam.',
      'Chiến thắng tác động tới cuộc đấu tranh ngoại giao ở Genève.',
      'Chiến thắng diễn ra trước Cách mạng tháng Tám.',
    ],
    [true, false, true, false],
    'Điện Biên Phủ thuộc Tây Bắc; thắng lợi năm 1954 diễn ra sau năm 1945, góp phần tạo thế cho ngoại giao.',
  );
  a.tf(
    'Xét quan hệ giữa các sự kiện trong năm 1975.',
    [
      'Chiến dịch Tây Nguyên diễn ra trước Chiến dịch Hồ Chí Minh.',
      'Ngày 30/4/1975 gắn với giải phóng Sài Gòn.',
      'Tổng tuyển cử thống nhất đất nước diễn ra ngay ngày 30/4/1975.',
      'Thắng lợi mùa Xuân 1975 kết thúc cuộc kháng chiến chống Mỹ, cứu nước.',
    ],
    [true, true, false, true],
    'Tổng tuyển cử chung cả nước được tổ chức năm 1976; ba nhận định còn lại đúng về trình tự và ý nghĩa.',
  );
  a.tf(
    'Xét các nhận định về đường lối Đổi mới ở Việt Nam.',
    [
      'Đại hội VI của Đảng năm 1986 đề ra đường lối Đổi mới.',
      'Đổi mới đồng nghĩa từ bỏ mục tiêu độc lập dân tộc.',
      'Đổi mới được triển khai trên nhiều lĩnh vực.',
      'Đổi mới chỉ là đổi tên các cơ quan.',
    ],
    [true, false, true, false],
    'Đổi mới là quá trình toàn diện, không phải từ bỏ mục tiêu độc lập hay chỉ thay tên tổ chức.',
  );
  a.tf(
    'Xét các nhận định về sự thành lập Liên hợp quốc.',
    [
      'Hiến chương được kí tại San Francisco năm 1945.',
      'Hiến chương có hiệu lực ngày 24/10/1945.',
      'Liên hợp quốc ra đời trước Chiến tranh thế giới thứ nhất.',
      'Duy trì hòa bình và an ninh quốc tế là một mục đích của tổ chức.',
    ],
    [true, true, false, true],
    'Hiến chương được kí 26/6/1945, có hiệu lực 24/10/1945; tổ chức ra đời khi Chiến tranh thế giới thứ hai kết thúc.',
  );
  a.tf(
    'Xét các nhận định về ASEAN trong giai đoạn hình thành.',
    [
      'ASEAN được thành lập năm 1967.',
      'Tuyên bố thành lập được kí tại Bangkok.',
      'Việt Nam là một trong năm nước sáng lập ASEAN.',
      'ASEAN là một hình thức hợp tác khu vực Đông Nam Á.',
    ],
    [true, true, false, true],
    'Năm nước sáng lập gồm Indonesia, Malaysia, Philippines, Singapore, Thái Lan. Việt Nam gia nhập năm 1995.',
  );
  a.tf(
    'Xét các nhận định về tư liệu và phương pháp học lịch sử.',
    [
      'Một hiện vật có thể cung cấp thông tin về đời sống quá khứ.',
      'Mọi hồi kí đều hoàn toàn không có yếu tố chủ quan.',
      'Đối chiếu nhiều nguồn giúp kiểm tra một nhận định.',
      'Cần phân biệt thời điểm sự kiện với thời điểm tài liệu được viết.',
    ],
    [true, false, true, true],
    'Hồi kí mang góc nhìn người viết; việc đối chiếu nguồn và xác định niên đại giúp đánh giá tư liệu.',
  );
  a.tf(
    'Xét các mốc lịch sử Việt Nam theo trình tự thời gian.',
    [
      'Cách mạng tháng Tám 1945 xảy ra trước chiến thắng Điện Biên Phủ.',
      'Đại hội VI diễn ra trước mùa Xuân 1975.',
      'Hiệp định Paris năm 1973 có trước ngày 30/4/1975.',
      'Tổng tuyển cử năm 1946 diễn ra sau Tuyên ngôn Độc lập.',
    ],
    [true, false, true, true],
    'Thứ tự các mốc liên quan là 1945, 1946, 1954, 1973, 1975, 1986.',
  );
  a.tf(
    'Đọc nhận xét tự biên soạn: “Lịch sử không chỉ là những ngày tháng rời rạc. Đặt một sự kiện vào bối cảnh giúp nhận ra nguyên nhân, điều kiện và tác động của nó.”',
    [
      'Nhận xét khuyến khích xem sự kiện trong mối liên hệ.',
      'Nhận xét cho rằng không cần xác định niên đại.',
      'Phân tích bối cảnh có thể hỗ trợ giải thích nguyên nhân.',
      'Chỉ biết một ngày tháng luôn đủ để đánh giá toàn bộ ý nghĩa sự kiện.',
    ],
    [true, false, true, false],
    'Đoạn nhận xét không phủ nhận niên đại; nó nhấn mạnh nhu cầu kết hợp thời gian với bối cảnh và quan hệ.',
  );
  a.mc(
    'Theo ngữ liệu, mốc nào đánh dấu Hiến chương Liên hợp quốc có hiệu lực?',
    ['26/6/1945', '24/10/1945', '8/8/1967', '2/9/1945'],
    'B',
    'Hiến chương có hiệu lực ngày 24/10/1945, khác với ngày kí 26/6.',
    'su-un',
  );
  a.mc(
    'Mục đích nào phù hợp nhất với sự ra đời của Liên hợp quốc?',
    [
      'Thiết lập chế độ thuộc địa mới',
      'Xóa bỏ mọi khác biệt văn hóa',
      'Duy trì hòa bình và an ninh quốc tế',
      'Thay thế chính phủ mọi quốc gia',
    ],
    'C',
    'Duy trì hòa bình và an ninh quốc tế là mục đích được nêu trong Hiến chương.',
    'su-un',
  );
  a.mc(
    'Cách đọc tư liệu nào giúp tránh nhầm lẫn giữa hai mốc của Hiến chương?',
    [
      'Phân biệt ngày kí với ngày có hiệu lực',
      'Chỉ ghi nhớ tên thành phố',
      'Bỏ qua mọi chú thích thời gian',
      'Coi mọi sự kiện năm 1945 là đồng thời',
    ],
    'A',
    'Tư liệu nêu hai hành động pháp lí khác nhau ở hai thời điểm.',
    'su-un',
  );
  a.mc(
    'Đặc điểm địa lí chung của năm nước sáng lập ASEAN là gì?',
    ['Đều thuộc Đông Á', 'Đều không có đường biển', 'Đều thuộc châu Âu', 'Đều thuộc Đông Nam Á'],
    'D',
    'Năm nước sáng lập thuộc khu vực Đông Nam Á.',
    'su-asean',
  );
  a.mc(
    'Quốc gia nào sau đây có tên trong nhóm sáng lập nêu ở ngữ liệu?',
    ['Việt Nam', 'Thái Lan', 'Lào', 'Campuchia'],
    'B',
    'Thái Lan là một trong năm nước kí Tuyên bố Bangkok năm 1967.',
    'su-asean',
  );
  a.mc(
    'Kết luận nào có căn cứ trực tiếp từ ngữ liệu?',
    [
      'ASEAN có mọi nước châu Á tham gia ngay năm 1967',
      'ASEAN ra đời trong năm 1945',
      'ASEAN được thành lập qua việc kí một tuyên bố chung',
      'ASEAN là tổ chức của một quốc gia',
    ],
    'C',
    'Năm nước kí Tuyên bố Bangkok, thành lập tổ chức hợp tác khu vực.',
    'su-asean',
  );
  a.match(
    'Ghép sự kiện với năm diễn ra.',
    [
      'Cách mạng tháng Tám',
      'Chiến thắng Điện Biên Phủ',
      'Giải phóng Sài Gòn',
      'Đại hội VI của Đảng',
    ],
    ['1986', '1954', '1945', '1975', '1967'],
    ['C', 'B', 'D', 'A'],
    'Các mốc lần lượt là 1945, 1954, 1975, 1986.',
  );
  a.match(
    'Ghép tổ chức hoặc sự kiện với địa danh liên quan trực tiếp.',
    [
      'Kí Hiến chương Liên hợp quốc năm 1945',
      'Kí Tuyên bố thành lập ASEAN',
      'Đọc Tuyên ngôn Độc lập ngày 2/9/1945',
      'Chiến dịch kết thúc ngày 7/5/1954',
    ],
    ['Bangkok', 'Điện Biên Phủ', 'San Francisco', 'Hà Nội', 'Paris'],
    ['C', 'A', 'D', 'B'],
    'Đối chiếu lần lượt: San Francisco, Bangkok, Hà Nội và Điện Biên Phủ.',
  );
  a.match(
    'Ghép mốc với sự kiện tương ứng.',
    ['6/1/1946', '27/1/1973', '25/4/1976', '28/7/1995'],
    [
      'Việt Nam gia nhập ASEAN',
      'Tổng tuyển cử đầu tiên ở Việt Nam',
      'Kí Hiệp định Paris về Việt Nam',
      'Tổng tuyển cử bầu Quốc hội chung cả nước',
      'Thành lập ASEAN',
    ],
    ['B', 'C', 'D', 'A'],
    'Bốn mốc tương ứng tổng tuyển cử đầu tiên, Hiệp định Paris, tổng tuyển cử chung và gia nhập ASEAN.',
  );
  a.match(
    'Ghép loại tư liệu với ví dụ phù hợp nhất.',
    ['Tư liệu hiện vật', 'Tư liệu chữ viết', 'Tư liệu truyền miệng', 'Tư liệu hình ảnh'],
    [
      'Bức ảnh chụp một buổi mít tinh',
      'Một bản nhật kí được lưu giữ',
      'Chiếc trống đồng trong bảo tàng',
      'Câu chuyện dân gian lưu truyền bằng lời kể',
      'Bản dự báo thời tiết cho ngày mai',
    ],
    ['C', 'B', 'D', 'A'],
    'Vật thể, văn bản, lời kể và ảnh là những dạng tư liệu có phương thức lưu giữ khác nhau.',
  );
  a.match(
    'Ghép yêu cầu nghiên cứu lịch sử với thao tác phù hợp.',
    [
      'Xác định trình tự',
      'Kiểm tra nguồn gốc',
      'Tìm điểm tương đồng',
      'Giải thích một nguyên nhân',
    ],
    [
      'So sánh đặc điểm của hai sự kiện',
      'Đối chiếu các mốc thời gian',
      'Tìm hiểu tác giả và hoàn cảnh tạo lập tài liệu',
      'Phân tích điều kiện dẫn tới sự kiện',
      'Sao chép một nhận định mà không kiểm chứng',
    ],
    ['B', 'C', 'A', 'D'],
    'Mỗi thao tác phục vụ lần lượt xác lập thời gian, đánh giá nguồn, so sánh và giải thích.',
  );
  a.short(
    'Việt Nam gia nhập ASEAN vào năm nào? Chỉ nhập bốn chữ số của năm.',
    '1995',
    'Việt Nam trở thành thành viên ASEAN ngày 28/7/1995.',
  );
  a.short(
    'Hiệp định Paris về chấm dứt chiến tranh, lập lại hòa bình ở Việt Nam được kí năm nào?',
    '1973',
    'Hiệp định được kí ngày 27/1/1973.',
  );
  a.short(
    'Cuộc Tổng tuyển cử đầu tiên của nước Việt Nam Dân chủ Cộng hòa diễn ra năm nào?',
    '1946',
    'Cuộc Tổng tuyển cử đầu tiên diễn ra ngày 6/1/1946.',
  );
  a.short(
    'ASEAN có bao nhiêu quốc gia sáng lập vào ngày 8/8/1967? Nhập một số nguyên.',
    '5',
    'Năm nước sáng lập là Indonesia, Malaysia, Philippines, Singapore và Thái Lan.',
  );
  a.short(
    'Sau cuộc Tổng tuyển cử chung cả nước, Quốc hội quyết định tên nước Cộng hòa xã hội chủ nghĩa Việt Nam vào năm nào?',
    '1976',
    'Quốc hội khóa VI quyết định tên nước ngày 2/7/1976.',
  );
  const paper: Paper = {
    questions: a.questions,
    sections: sections(false),
    passages: [
      {
        id: 'su-un',
        instruction: 'Đọc thông tin và trả lời câu 10 đến câu 12.',
        content: {
          text: 'Sau Chiến tranh thế giới thứ hai, nhu cầu xây dựng một cơ chế hợp tác quốc tế nhằm ngăn ngừa chiến tranh trở nên cấp thiết. Hiến chương Liên hợp quốc được kí tại San Francisco ngày 26/6/1945 và có hiệu lực ngày 24/10/1945. Duy trì hòa bình và an ninh quốc tế là một trong các mục đích của tổ chức.',
        },
        citation:
          'Tự biên soạn từ thông tin lịch sử Hiến chương trên un.org; không trích nguyên văn.',
      },
      {
        id: 'su-asean',
        instruction: 'Đọc thông tin và trả lời câu 13 đến câu 15.',
        content: {
          text: 'Ngày 8/8/1967 tại Bangkok, đại diện Indonesia, Malaysia, Philippines, Singapore và Thái Lan kí Tuyên bố ASEAN. Sự kiện này đánh dấu sự thành lập Hiệp hội các quốc gia Đông Nam Á, một tổ chức hợp tác khu vực.',
        },
        citation:
          'Tự biên soạn từ tư liệu về sự thành lập ASEAN trên asean.org; không trích nguyên văn.',
      },
    ],
  };
  return {
    slug: 'lich-su',
    title: 'Lịch sử – Đề luyện V-SAT tự biên soạn 01',
    minutes: 60,
    paper,
    key: a.key,
  };
}

export const launchPapers = [literature(), history(), ...additionalPapers];
