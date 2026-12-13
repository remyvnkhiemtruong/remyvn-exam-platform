'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useUser } from '@/components/providers';
import { Failure } from '@/components/common';
import { RichContent } from '@/exam-clients/vsat/versions/2027/renderers/rich-content';
import type { AnswerMap, AnswerKey, AnswerValue, Paper, Result } from '@/lib/types';
import { formatTime } from '../../../../../packages/exam-core/src/index.ts';
function displayAnswer(value: AnswerValue) {
  if (value === null) return 'Chưa trả lời';
  if (Array.isArray(value))
    return value
      .map(
        (v, i) =>
          'Ý ' +
          (i + 1) +
          ': ' +
          (v === null ? 'Chưa trả lời' : typeof v === 'boolean' ? (v ? 'Đúng' : 'Sai') : v),
      )
      .join(' · ');
  return value || 'Chưa trả lời';
}
export function Results({ attemptId }: { attemptId: string }) {
  const user = useUser();
  const [review, setReview] = useState(false);
  const result = useQuery({
    queryKey: ['result', attemptId],
    queryFn: () => api<Result>(`/attempts/${attemptId}/result`),
    enabled: !!user.data,
    retry: false,
  });
  const reviewData = useQuery({
    queryKey: ['review', attemptId],
    queryFn: () =>
      api<{ paper: Paper; answers: AnswerMap; solutions: AnswerKey }>(
        `/attempts/${attemptId}/review`,
      ),
    enabled: review && !!result.data?.canReview,
    retry: false,
  });
  if (user.isPending || (user.data && result.isPending))
    return (
      <div className="container section" role="status">
        Đang tải kết quả...
      </div>
    );
  if (!user.data)
    return (
      <div className="container section">
        <h1>Kết quả cá nhân</h1>
        <Link
          className="button button-primary"
          href={`/login?next=${encodeURIComponent(`/vsat/results/${attemptId}`)}`}
        >
          Đăng nhập để xem kết quả
        </Link>
      </div>
    );
  if (result.error || !result.data)
    return (
      <div className="container section">
        <Failure message={result.error?.message ?? 'Chưa có kết quả.'} />
      </div>
    );
  const r = result.data;
  const displayScore = r.grade.pendingManual ? r.grade.autoPoints : r.grade.totalPoints;
  return (
    <div className="container section narrow">
      <section className="vsat-result-card" aria-label="Thông tin thí sinh và điểm thi">
        <h2>Thông tin thí sinh</h2>
        <p className="vsat-result-meta">Tên đăng nhập: {user.data.username}</p>
        <p className="vsat-result-meta">Họ và tên: {user.data.fullName}</p>
        <div className="vsat-result-score">Điểm thi: {displayScore} điểm</div>
        {r.grade.pendingManual && (
          <p className="vsat-result-note">
            Chờ chấm tự luận · Phần tự động: {r.grade.autoPoints} điểm
          </p>
        )}
      </section>
      <div className="vsat-result-exit-row">
        <Link className="button vsat-exit-button" href="/exams">
          Thoát
        </Link>
      </div>
      <p className="eyebrow">{r.status === 'EXPIRED' ? 'ĐÃ KẾT THÚC DO HẾT GIỜ' : 'ĐÃ NỘP BÀI'}</p>
      <h1>{r.exam.title}</h1>
      <p>
        {r.exam.subjectName} · {formatTime(r.elapsedSeconds)} làm bài · Nộp lúc{' '}
        {new Date(r.submittedAt).toLocaleString('vi-VN')}
      </p>
      <div className="results-hero">
        <p className="eyebrow">{r.grade.pendingManual ? 'ĐIỂM PHẦN ĐÃ CHẤM' : 'ĐIỂM'}</p>
        <div className="result-score">
          {r.grade.pendingManual ? r.grade.autoPoints : r.grade.totalPoints}
          <span>
            {' '}
            /{' '}
            {r.grade.pendingManual
              ? r.grade.maxPoints -
                r.grade.questions
                  .filter((q) => q.points === null)
                  .reduce((s, q) => s + q.maxPoints, 0)
              : r.grade.maxPoints}
          </span>
        </div>
        {r.grade.pendingManual && (
          <p>
            Chờ chấm tự luận · Tối đa{' '}
            {r.grade.questions
              .filter((q) => q.points === null)
              .reduce((s, q) => s + q.maxPoints, 0)}{' '}
            điểm. Chưa có tổng điểm.
          </p>
        )}
        <p>Điểm chưa quy đổi sang thang điểm năng lực.</p>
      </div>
      <div className="results-stats">
        <div>
          <strong>{r.completed}</strong>
          <span>Câu hoàn thành</span>
        </div>
        <div>
          <strong>{r.correct}</strong>
          <span>Đúng toàn bộ</span>
        </div>
        <div>
          <strong>{r.wrong}</strong>
          <span>Sai / đúng một phần</span>
        </div>
        <div>
          <strong>{r.unanswered}</strong>
          <span>Chưa trả lời</span>
        </div>
      </div>
      <h2>Điểm theo từng phần</h2>
      <div className="structure-table">
        {r.grade.sections.map((s) => (
          <div key={s.id}>
            <strong>Phần {s.id}</strong>
            <span>{s.pendingManual ? 'Chờ chấm' : `${s.points} / ${s.maxPoints}`}</span>
          </div>
        ))}
      </div>
      <div className="hero-actions section">
        {r.canReview && (
          <button className="button button-secondary" onClick={() => setReview(!review)}>
            {review ? 'Ẩn đáp án' : 'Xem đáp án và lời giải'}
          </button>
        )}
        <Link
          className="button button-primary"
          href={
            r.exam.typeCode && r.exam.typeCode !== 'VSAT'
              ? `/exams/${r.exam.id}`
              : `/vsat/exams/${r.exam.id}`
          }
        >
          Làm lại
        </Link>
        <Link className="text-link" href={`/exams?type=${r.exam.typeCode ?? 'VSAT'}`}>
          Về kho đề
        </Link>
      </div>
      {!r.canReview && <p>Đáp án chưa công bố.</p>}
      {reviewData.error && <Failure message={reviewData.error.message} />}
      <div>
        {review &&
          reviewData.data?.paper.questions.map((q) => (
            <article key={q.id} className="review-question">
              <h3>
                Câu {q.number} ·{' '}
                {r.grade.questions.find((s) => s.questionId === q.id)?.points ?? 'Chờ chấm'}
              </h3>
              <div className="review-prompt">
                <RichContent content={q.prompt} />
              </div>
              <p>Đáp án của bạn:</p>
              <pre>{displayAnswer(reviewData.data.answers[q.id]?.value ?? null)}</pre>
              {q.kind !== 'ESSAY' && (
                <>
                  <p>Đáp án đúng:</p>
                  <pre>{displayAnswer(reviewData.data.solutions[q.id]?.value ?? null)}</pre>
                </>
              )}
              <p>{reviewData.data.solutions[q.id]?.explanation}</p>
            </article>
          ))}
      </div>
    </div>
  );
}
