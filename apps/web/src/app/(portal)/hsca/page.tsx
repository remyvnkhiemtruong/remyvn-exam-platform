import Link from 'next/link';
import { ArrowRight, Clock3, Layers3, Trophy } from 'lucide-react';
import { publicApi } from '@/lib/api';
import { ExamCard, Failure } from '@/components/common';
import type { ExamSummary, Subject } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Luyện thi H-SCA — ĐHSP TP.HCM' };

export default async function HscaHubPage() {
  const [subjects, exams] = await Promise.all([
    publicApi<Subject[]>('/exam-types/HSCA/subjects').catch(() => [] as Subject[]),
    publicApi<{ items: ExamSummary[] }>('/exams?type=HSCA&pageSize=12')
      .then((v) => ({ items: v.items, failed: false }))
      .catch(() => ({ items: [] as ExamSummary[], failed: true })),
  ]);

  return (
    <div className="container section">
      <div className="entry-heading">
        <div>
          <p className="portal-kicker">H-SCA · ĐẠI HỌC SƯ PHẠM TP.HCM (HCMUE)</p>
          <h1>Đánh giá năng lực chuyên biệt H-SCA</h1>
          <p>
            6 môn thi độc lập trên máy tính (Toán, Vật lí, Hóa học, Sinh học, Ngữ văn, Tiếng Anh)
            theo định dạng 2025–2026 trên thang điểm 10, gồm trắc nghiệm nhiều lựa chọn, khai thác
            dữ liệu tổng hợp và điền đáp số.
          </p>
        </div>
        <div className="entry-summary">
          <span>
            <Clock3 size={18} /> 90 phút / môn (Tiếng Anh 180 phút)
          </span>
          <span>
            <Trophy size={18} /> Thang 10 điểm
          </span>
          <p>
            <Layers3 size={14} /> KHTN & Toán: 40 câu (3 phần) · Ngữ văn: 22 câu · Tiếng Anh: 4 kỹ
            năng.
          </p>
        </div>
      </div>

      <section className="entry-structure">
        <h2>Cấu trúc bài thi H-SCA (Toán & Khoa học tự nhiên)</h2>
        <div>
          <article>
            <p>PHẦN 01 · 25 CÂU</p>
            <h3>Câu hỏi đơn trắc nghiệm</h3>
            <span>20 câu chọn 1 đáp án đúng và 5 câu nhiều phương án lựa chọn.</span>
          </article>
          <article>
            <p>PHẦN 02 · 5 CÂU</p>
            <h3>Khai thác dữ liệu tổng hợp</h3>
            <span>Chùm 5 câu hỏi trắc nghiệm khai thác cùng một ngữ liệu hoặc số liệu khoa học.</span>
          </article>
          <article>
            <p>PHẦN 03 · 10 CÂU</p>
            <h3>Câu hỏi điền đáp số</h3>
            <span>Thí sinh tính toán và nhập trực tiếp đáp số chính xác trên máy tính.</span>
          </article>
        </div>
      </section>

      {subjects.length > 0 && (
        <section className="portal-section">
          <div className="portal-section-heading">
            <div>
              <p className="portal-kicker">6 MÔN THI ĐỘC LẬP</p>
              <h2>Chọn môn H-SCA</h2>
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
                <Link href={`/exams?type=HSCA&subject=${s.slug}`}>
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
            <p className="portal-kicker">KHO ĐỀ H-SCA</p>
            <h2>Đề luyện tập hiện có</h2>
          </div>
          <Link className="text-link" href="/exams?type=HSCA">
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
          <p className="empty">Chưa có đề H-SCA được xuất bản.</p>
        )}
      </section>
    </div>
  );
}
