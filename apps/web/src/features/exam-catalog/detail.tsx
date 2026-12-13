'use client';
import { useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Clock3, FileText, Layers3, Trophy } from 'lucide-react';
import type { ExamDetail, Mode } from '@/lib/types';
import { EXAM_KIND_LABELS, formatExamCode } from '../../../../../packages/exam-config/src/index';
export function ExamDetailView({ exam }: { exam: ExamDetail }) {
  const practiceAvailable = exam.modes.includes('PRACTICE');
  const [mode, setMode] = useState<Mode>('SIMULATION');
  const code = exam.typeCode ?? 'VSAT';
  const slug = code.toLowerCase();
  const sectioned = code === 'HSA' || code === 'QDA';
  return (
    <div className="container section">
      <div className="breadcrumb">
        <Link href={`/${slug}`}>{formatExamCode(code)}</Link>
        <span>/</span>
        <Link href={code === 'VSAT' ? `/vsat/${exam.subjectSlug}` : `/exams?type=${code}`}>
          {exam.subjectName}
        </Link>
        <span>/</span> Chi tiết đề
      </div>
      <div className="detail-grid">
        <article>
          <p className="eyebrow">
            {(EXAM_KIND_LABELS[exam.kind] ?? 'Đề thi').toUpperCase()} · {exam.year}
          </p>
          <h1>{exam.title}</h1>
          <p className="detail-description">
            {exam.source.startsWith('Tự biên soạn') ? 'Đề tự biên soạn.' : exam.description}
            {exam.subjectSlug === 'ngu-van' && ' Phần tự luận chờ chấm.'}
          </p>
          <div className="detail-metrics">
            {[
              [Clock3, `${exam.minutes} phút`],
              [FileText, `${exam.questionCount} câu`],
              [Layers3, `${exam.sections.length} phần`],
              [Trophy, `${exam.maxPoints} điểm`],
            ].map(([Icon, text]) => {
              const I = Icon as typeof Clock3;
              return (
                <span key={String(text)}>
                  <I size={18} />
                  {String(text)}
                </span>
              );
            })}
          </div>
          <h2>Cấu trúc đề thi</h2>
          <div className="structure-table">
            {exam.sections.map((s) => (
              <div key={s.id}>
                <span>{s.id.toString().padStart(2, '0')}</span>
                <strong>{s.instruction}</strong>
                <span>{s.maxPoints} điểm</span>
              </div>
            ))}
          </div>
          <dl className="detail-source">
            <div>
              <dt>Nguồn đề</dt>
              <dd>{exam.source.startsWith('Tự biên soạn') ? 'Tự biên soạn' : exam.source}</dd>
            </div>
          </dl>
        </article>
        <aside className="start-panel">
          <p className="eyebrow">CHỌN CÁCH LÀM BÀI</p>
          {!sectioned && (
            <fieldset>
              <legend className="sr-only">Chế độ làm bài</legend>
              {exam.modes.map((m) => (
                <label className={mode === m ? 'mode-choice selected' : 'mode-choice'} key={m}>
                  <input
                    type="radio"
                    name="mode"
                    checked={mode === m}
                    onChange={() => setMode(m)}
                  />
                  <span>
                    <strong>{m === 'PRACTICE' ? 'Luyện tập' : 'Thi chính thức / Thi thử'}</strong>
                    <small>
                      {m === 'PRACTICE'
                        ? 'Làm lại đề sau khi kỳ thi kết thúc; xem đáp án đã công bố.'
                        : 'Tính giờ chuẩn quy chế; hết giờ bài tự kết thúc.'}
                    </small>
                  </span>
                </label>
              ))}
              {!practiceAvailable && (
                <p className="detail-mode-note">
                  Chế độ luyện tập hiện đang tắt và chỉ khả dụng sau khi kỳ thi kết thúc.
                </p>
              )}
            </fieldset>
          )}
          {sectioned && (
            <p>
              Ba phần thi liên tiếp, đồng hồ riêng cho từng phần. Phần đã kết thúc không thể quay
              lại.
            </p>
          )}
          <p>Thời gian làm bài: {exam.minutes} phút, tính từ khi bấm bắt đầu.</p>
          <Link
            className="button button-primary"
            href={
              sectioned ? `/${slug}#exam-${exam.id}` : `/${slug}/instructions/${exam.id}?mode=${mode}`
            }
          >
            Đọc hướng dẫn <ArrowRight size={17} />
          </Link>
        </aside>
      </div>
    </div>
  );
}
