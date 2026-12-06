import Link from 'next/link';
import { ArrowRight, Clock3, Layers3, Trophy } from 'lucide-react';
import { publicApi } from '@/lib/api';
import { ExamCard, Failure } from '@/components/common';
import type { ExamSummary, Subject } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Luyện thi Tốt nghiệp THPT 2025–2026' };

export default async function ThptHubPage() {
  const [subjects, exams] = await Promise.all([
    publicApi<Subject[]>('/exam-types/THPT/subjects').catch(() => [] as Subject[]),
    publicApi<{ items: ExamSummary[] }>('/exams?type=THPT&pageSize=12')
      .then((v) => ({ items: v.items, failed: false }))
      .catch(() => ({ items: [] as ExamSummary[], failed: true })),
  ]);

  return (
    <div className="container section">
      <div className="entry-heading">
        <div>
          <p className="portal-kicker">THPT · CHƯƠNG TRÌNH GDPT 2018</p>
          <h1>Thi tốt nghiệp THPT 2025–2026</h1>
          <p>
            Đề thi thử và luyện tập theo đúng định dạng mới của Bộ GD&ĐT gồm 3 phần: Trắc nghiệm 4
            lựa chọn, Đúng/Sai 4 ý chấm theo bậc (0,1 – 0,25 – 0,5 – 1,0 điểm) và Trả lời ngắn trên
            thang 10 điểm.
          </p>
        </div>
        <div className="entry-summary">
          <span>
            <Clock3 size={18} /> Toán 90 phút · Môn khác 50 phút
          </span>
          <span>
            <Trophy size={18} /> Thang 10 điểm
          </span>
          <p>
            <Layers3 size={14} /> Chấm điểm tự động chính xác từng bậc Đúng/Sai và Trả lời ngắn.
          </p>
        </div>
      </div>

      <section className="entry-structure">
        <h2>Cấu trúc đề trắc nghiệm THPT 2025–2026</h2>
        <div>
          <article>
            <p>PHẦN I · 0,25 ĐIỂM / CÂU</p>
            <h3>Trắc nghiệm 4 lựa chọn</h3>
            <span>Toán 12 câu (3,0đ) · Các môn KHTN/KHXH 18 câu (4,5đ) · Tiếng Anh 40 câu (10đ).</span>
          </article>
          <article>
            <p>PHẦN II · TỐI ĐA 1,0 ĐIỂM / CÂU</p>
            <h3>Trắc nghiệm Đúng / Sai</h3>
            <span>Mỗi câu 4 ý: đúng 1 ý 0,1đ · đúng 2 ý 0,25đ · đúng 3 ý 0,5đ · đúng 4 ý 1,0đ.</span>
          </article>
          <article>
            <p>PHẦN III · TRẢ LỜI NGẮN</p>
            <h3>Điền kết quả tính toán</h3>
            <span>Môn Toán 6 câu (0,5đ/câu) · Các môn KHTN/KHXH 6 câu (0,25đ/câu).</span>
          </article>
        </div>
      </section>

      {subjects.length > 0 && (
        <section className="portal-section">
          <div className="portal-section-heading">
            <div>
              <p className="portal-kicker">MÔN THI TỐT NGHIỆP</p>
              <h2>Chọn môn THPT</h2>
            </div>
          </div>
          <div className="portal-exam-grid">
            {subjects.map((s) => (
              <article className="portal-exam-card" key={s.slug}>
                <div className="portal-card-top">
                  <span>{s.minutes} phút</span>
                  <span>{s.examCount ?? 0} đề</span>
                </div>
                <h3>{s.name}</h3>
                <p>
                  {s.questionCount} câu · Thang {s.maxPoints} điểm.
                </p>
                <Link href={`/exams?type=THPT&subject=${s.slug}`}>
                  Xem đề {s.name} <ArrowRight size={17} />
                </Link>
              </article>
            ))}
          </div>
        </section>
      )}

      <section className="portal-section">
        <div className="portal-section-heading">
          <div>
            <p className="portal-kicker">KHO ĐỀ THPT</p>
            <h2>Đề thi thử & luyện tập hiện có</h2>
          </div>
          <Link className="text-link" href="/exams?type=THPT">
            Xem trong kho đề <ArrowRight size={17} />
          </Link>
        </div>
        {exams.failed ? (
          <Failure />
        ) : exams.items.length ? (
          <div className="exam-list">
            {exams.items.map((exam) => (
              <ExamCard key={exam.id} exam={exam} />
            ))}
          </div>
        ) : (
          <p className="empty">Chưa có đề THPT được xuất bản.</p>
        )}
      </section>
    </div>
  );
}
