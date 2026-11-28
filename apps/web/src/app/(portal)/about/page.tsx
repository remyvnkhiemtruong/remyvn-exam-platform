import { PageHeading } from '@/components/common';
export default function About() {
  return (
    <article className="container section narrow prose">
      <PageHeading
        eyebrow="GIỚI THIỆU"
        title="Thi trực tuyến"
        description="Làm đề V-SAT theo từng môn và xem kết quả sau khi nộp."
      />
      <p>Hiện có V-SAT, HSA và QDA. Các kỳ thi khác chưa mở.</p>
      <p>Đề luyện tập được tự biên soạn, không phải đề thi chính thức.</p>
    </article>
  );
}
