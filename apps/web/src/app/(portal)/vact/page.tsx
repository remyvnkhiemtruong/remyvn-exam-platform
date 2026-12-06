import Link from 'next/link';
import { ArrowRight, Clock3, Layers3, Trophy } from 'lucide-react';
import { publicApi } from '@/lib/api';
import { ExamCard, Failure } from '@/components/common';
import type { ExamSummary } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Luyện thi V-ACT — ĐHQG TP.HCM' };

export default async function VactHubPage() {
  const exams = await publicApi<{ items: ExamSummary[] }>('/exams?type=VACT&pageSize=12')
    .then((v) => ({ items: v.items, failed: false }))
    .catch(() => ({ items: [] as ExamSummary[], failed: true }));

  return (
    <div className="container section">
      <div className="entry-heading">
        <div>
          <p className="portal-kicker">V-ACT · ĐẠI HỌC QUỐC GIA TP.HCM</p>
          <h1>Đánh giá năng lực V-ACT</h1>
          <p>
            Bài thi tổng hợp theo cấu trúc 2025–2026 gồm 120 câu trắc nghiệm 4 lựa chọn trong 150
            phút, đánh giá toàn diện năng lực ngôn ngữ, tư duy định lượng và tư duy khoa học trên
            thang 1.200 điểm.
          </p>
        </div>
        <div className="entry-summary">
          <span>
            <Clock3 size={18} /> 150 phút · 120 câu
          </span>
          <span>
            <Trophy size={18} /> Thang 1.200 điểm
          </span>
          <p>
            <Layers3 size={14} /> 3 phần: Sử dụng ngôn ngữ (60) · Toán học (30) · Tư duy khoa học
            (30).
          </p>
        </div>
      </div>

      <section className="entry-structure">
        <h2>Cấu trúc bài thi V-ACT 2025–2026</h2>
        <div>
          <article>
            <p>PHẦN 01 · 600 ĐIỂM</p>
            <h3>Sử dụng ngôn ngữ</h3>
            <span>60 câu (30 câu Tiếng Việt + 30 câu Tiếng Anh): đọc hiểu, ngữ pháp, từ vựng.</span>
          </article>
          <article>
            <p>PHẦN 02 · 300 ĐIỂM</p>
            <h3>Toán học</h3>
            <span>30 câu đánh giá tư duy định lượng, đại số, giải tích, hình học và xác suất.</span>
          </article>
          <article>
            <p>PHẦN 03 · 300 ĐIỂM</p>
            <h3>Tư duy khoa học</h3>
            <span>30 câu (12 câu Logic & phân tích số liệu + 18 câu Suy luận khoa học).</span>
          </article>
        </div>
      </section>

      <section className="portal-section">
        <div className="portal-section-heading">
          <div>
            <p className="portal-kicker">KHO ĐỀ V-ACT</p>
            <h2>Đề luyện tập hiện có</h2>
          </div>
          <Link className="text-link" href="/exams?type=VACT">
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
          <p className="empty">Chưa có đề V-ACT được xuất bản.</p>
        )}
      </section>
    </div>
  );
}
