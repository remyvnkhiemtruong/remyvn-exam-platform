'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useState, useRef } from 'react';
import { ArrowRight, ArrowUpRight, Clock3, FileText } from 'lucide-react';
import { useUser } from '@/components/providers';
import { api } from '@/lib/api';
import { Failure } from '@/components/common';
import type { ExamSummary } from '@/lib/types';
import { sectionedConfig } from '../../../../../packages/exam-config/src/sectioned.ts';
export function SectionedEntry({ code }: { code: 'HSA' | 'QDA' }) {
  const user = useUser();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const startKeys = useRef<Record<string, string>>({});
  const starting = useRef(false);
  const exams = useQuery({
    queryKey: ['sectioned-catalog', code],
    queryFn: () => api<{ items: ExamSummary[] }>(`/exams?type=${code}&pageSize=50`),
  });
  const minutes = sectionedConfig[code].minutes;
  async function start(examId: string) {
    if (starting.current || !agreed || !user.data) return;
    starting.current = true;
    setBusy(true);
    setError('');
    startKeys.current[examId] ??= crypto.randomUUID();
    try {
      const result = await api<{ id: string }>(`/exams/${examId}/attempts`, {
        method: 'POST',
        body: JSON.stringify({ mode: 'SIMULATION', idempotencyKey: startKeys.current[examId] }),
      });
      location.assign(`/${code.toLowerCase()}/exam-room/${result.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không mở được bài.');
      setBusy(false);
      starting.current = false;
    }
  }
  return (
    <div className={`container section sectioned-entry ${code.toLowerCase()}-entry`}>
      <div className="breadcrumb">
        <Link href="/">Trang chủ</Link>
        <span>/</span>
        {code}
      </div>
      <div className="entry-heading">
        <div>
          <p className="portal-kicker">THAM CHIẾU NĂM 2026 · THI TRÊN MÁY TÍNH</p>
          <h1>Luyện thi {code}</h1>
          <p>
            {code === 'HSA'
              ? 'Đánh giá năng lực ĐHQG Hà Nội'
              : 'Đánh giá năng lực khối trường Quân đội'}
          </p>
          <div className="portal-actions">
            <a className="button button-primary" href="#papers">
              Chọn đề luyện tập <ArrowRight size={17} />
            </a>
            <Link className="text-link" href={`/exams?type=${code}`}>
              Mở kho đề <ArrowUpRight size={16} />
            </Link>
          </div>
        </div>
        <aside className="entry-summary">
          <span>
            <Clock3 size={20} />
            195 phút làm bài
          </span>
          <span>
            <FileText size={20} />
            150 câu tính điểm
          </span>
          <p>3 phần liên tiếp · tối đa 150 điểm</p>
        </aside>
      </div>
      <section className="entry-structure" aria-labelledby="entry-structure-title">
        <h2 id="entry-structure-title">Cấu trúc bài thi</h2>
        <div>
          {['Toán học và xử lí số liệu', 'Văn học – Ngôn ngữ', 'Khoa học hoặc Tiếng Anh'].map(
            (name, i) => (
              <article key={name}>
                <p>PHẦN 0{i + 1}</p>
                <h3>{name}</h3>
                <span>50 câu · {minutes[i]} phút · 50 điểm</span>
              </article>
            ),
          )}
        </div>
      </section>
      <div className="entry-detail-grid">
        <aside className="start-panel">
          <h2>Thông tin cá nhân</h2>
          {user.data ? (
            <>
              <p>{user.data.fullName}</p>
              <p>{user.data.username}</p>
              <Link href="/student">Lịch sử làm bài</Link>
            </>
          ) : user.isPending ? (
            <p role="status">Đang kiểm tra tài khoản…</p>
          ) : (
            <Link href={`/login?next=/${code.toLowerCase()}`}>Đăng nhập</Link>
          )}
        </aside>
        <article className="prose">
          <h2>Hướng dẫn làm bài</h2>
          <p>
            Làm lần lượt 3 phần. Khi hết giờ hoặc kết thúc một phần, bạn không thể quay lại phần đó.
          </p>
          <ol>
            <li>Toán học và xử lí số liệu: 50 câu, {minutes[0]} phút.</li>
            <li>Văn học – Ngôn ngữ: 50 câu, {minutes[1]} phút.</li>
            <li>Khoa học hoặc Tiếng Anh: 50 câu, {minutes[2]} phút.</li>
          </ol>
          <p>
            {code === 'HSA'
              ? 'Phần Khoa học: chọn 3 trong 5 môn Vật lí, Hóa học, Sinh học, Lịch sử, Địa lí.'
              : 'Phần Khoa học: chọn Vật lí – Hóa học, Hóa học – Sinh học, Vật lí – Sinh học hoặc Lịch sử – Địa lí.'}
          </p>
          <p>Mỗi câu đúng được 1 điểm. Điểm tối đa: 150. Đề làm quen không có câu thử nghiệm.</p>
          <p>
            Bài làm tự lưu. Kiểm tra trạng thái lưu trước khi kết thúc phần. Khi mất mạng, đồng hồ
            vẫn chạy; đáp án gửi sau hạn không được tính điểm.
          </p>
          <p>
            Có thể mở toàn màn hình để tập trung làm bài. Chế độ luyện tập cũng hỗ trợ cửa sổ và
            điện thoại. Đề tự biên soạn, mức cơ bản để làm quen thao tác.
          </p>
          <details className="entry-references">
            <summary>Phiên bản và nguồn tham chiếu</summary>
            <p>
              Quy chế tham chiếu: năm 2026. Các đề làm quen không có câu thử nghiệm hoặc thời gian
              bổ sung.
            </p>
            <p>
              {code === 'HSA'
                ? 'Chọn tổ hợp trước phần thứ ba. Khoa học phân bổ 17/17/16 câu theo thứ tự môn được hiển thị.'
                : 'Chọn tổ hợp trước phần thứ nhất trong 45 giây. Mỗi cặp khoa học gồm 25 câu mỗi môn.'}
            </p>
            <p>
              Thời gian chờ đầu mỗi phần là cấu hình luyện tập. Kết quả được lưu trong lịch sử cá
              nhân.
            </p>
            <a
              className="text-link"
              href={
                code === 'HSA'
                  ? 'https://www.hsa.edu.vn/huong-dan/dang-thuc-bai-thi'
                  : 'https://qda.edu.vn/bai-dang/1'
              }
              target="_blank"
              rel="noreferrer"
            >
              Xem nguồn chính thức <ArrowUpRight size={15} />
            </a>
            <p>
              {code === 'HSA'
                ? 'Giao diện tham khảo ảnh được cung cấp; chưa đo độ tương đồng.'
                : 'Bố cục QDA là bản mô phỏng. Chưa xác minh được ảnh giao diện phần mềm chính thức.'}
            </p>
          </details>
          <h2 id="papers">Chọn đề luyện tập</h2>
          <label className="agreement">
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
            Tôi đã đọc hướng dẫn.
          </label>
          {error && <p role="alert">{error}</p>}
          {exams.isError ? (
            <Failure message={exams.error.message} />
          ) : exams.isPending ? (
            <p>Đang tải đề…</p>
          ) : exams.data?.items.length ? (
            exams.data.items.map((exam) => (
              <div className="exam-row" key={exam.id} id={`exam-${exam.id}`}>
                <div>
                  <h3>
                    <Link href={`/exams/${exam.id}`}>{exam.title}</Link>
                  </h3>
                  <p>
                    {exam.questionCount} câu · {exam.minutes} phút · {exam.maxPoints} điểm
                  </p>
                </div>
                {user.data ? (
                  <button
                    className="button button-primary"
                    disabled={!agreed || busy}
                    onClick={() => void start(exam.id)}
                  >
                    {busy ? 'Đang mở bài…' : 'Bắt đầu thi'}
                  </button>
                ) : (
                  <Link
                    className="button button-primary"
                    href={`/login?next=/${code.toLowerCase()}`}
                  >
                    Đăng nhập
                  </Link>
                )}
              </div>
            ))
          ) : (
            <p>Chưa có đề.</p>
          )}
        </article>
      </div>
    </div>
  );
}
