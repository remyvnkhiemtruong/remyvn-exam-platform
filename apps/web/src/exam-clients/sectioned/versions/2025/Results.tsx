'use client';
import Link from 'next/link';
import { useSectionResult } from '@/exam-clients/sectioned/use-result';
import './results.css';

export function SectionedResults({ attemptId, code }: { attemptId: string; code: 'HSA' | 'QDA' }) {
  const slug = code.toLowerCase();
  const query = useSectionResult(attemptId, code);
  const r = query.data;
  const scoredQuestions = r
    ? r.grade.questions.filter((q) => q.maxPoints > 0 || q.points === null)
    : [];
  return (
    <main className="sectioned-result">
      <h1>KẾT QUẢ BÀI THI {code}</h1>
      {query.error ? (
        <div role="alert">
          <p>{query.error.message}</p>
          <Link href={`/login?next=/${slug}/results/${attemptId}`}>
            Đăng nhập để kiểm tra bài làm
          </Link>
        </div>
      ) : !r ? (
        <p role="status">Đang tải kết quả…</p>
      ) : (
        <>
          <p>{r.exam.title}</p>
          {r.selectedBranch && <p>Phần tự chọn: {r.selectedBranch.title}</p>}
          <table>
            <caption>Điểm từng phần và tổng điểm</caption>
            <thead>
              <tr>
                <th scope="col">Phần thi</th>
                <th scope="col">Số câu</th>
                <th scope="col">Điểm</th>
                <th scope="col">Tỉ lệ</th>
              </tr>
            </thead>
            <tbody>
              {r.grade.sections.map((s) => (
                <tr key={s.id}>
                  <th scope="row">
                    {r.exam.sections.find((section) => section.id === s.id)?.title ??
                      `Phần ${s.id}`}
                  </th>
                  <td>{scoredQuestions.filter((q) => q.section === s.id).length}</td>
                  <td>
                    {!r.canReview
                      ? 'Chờ công bố'
                      : s.pendingManual
                        ? 'Chờ chấm'
                        : `${s.points}/${s.maxPoints}`}
                  </td>
                  <td>
                    {!r.canReview || s.pendingManual
                      ? '—'
                      : s.maxPoints > 0
                        ? `${Math.round((s.points / s.maxPoints) * 100)}%`
                        : '0%'}
                  </td>
                </tr>
              ))}
              <tr>
                <th scope="row">Tổng</th>
                <td>{scoredQuestions.length}</td>
                <td>
                  {r.grade.totalPoints ?? 'Chờ chấm'}/{r.grade.maxPoints}
                </td>
                <td>
                  {r.grade.maxPoints > 0 && r.grade.totalPoints !== null
                    ? `${Math.round((r.grade.totalPoints / r.grade.maxPoints) * 100)}%`
                    : '—'}
                </td>
              </tr>
            </tbody>
          </table>
          <p>Đã nộp bài.</p>
          {r.essayFeedback &&
            r.essayFeedback.some((item) => item.points !== null || item.comment.trim()) && (
              <section aria-label="Điểm và nhận xét tự luận" style={{ marginTop: '16px' }}>
                <h2>Điểm &amp; nhận xét bài tự luận</h2>
                {r.essayFeedback
                  .filter((item) => item.points !== null || item.comment.trim())
                  .map((item) => (
                    <div
                      key={item.questionId}
                      style={{
                        border: '1px solid currentColor',
                        borderRadius: '8px',
                        padding: '10px 12px',
                        marginBottom: '8px',
                      }}
                    >
                      <strong>
                        Câu {item.number}:{' '}
                        {item.points !== null
                          ? `${item.points}/${item.maxPoints} điểm`
                          : 'Chờ chấm'}
                      </strong>
                      {item.comment.trim() && (
                        <p style={{ margin: '6px 0 0', whiteSpace: 'pre-wrap' }}>{item.comment}</p>
                      )}
                    </div>
                  ))}
              </section>
            )}
          <p>
            Nộp lúc {new Date(r.submittedAt).toLocaleString('vi-VN')} ·{' '}
            {r.status === 'EXPIRED' ? 'Kết thúc do hết giờ' : 'Nộp chủ động'}
          </p>
          {!r.canReview && <p>Đáp án chưa được công bố cho bài thi này.</p>}
          <nav aria-label="Sau bài thi">
            <Link href={`/${slug}`}>Đóng bài thi</Link>
            <Link href="/student">Lịch sử làm bài</Link>
          </nav>
        </>
      )}
    </main>
  );
}
