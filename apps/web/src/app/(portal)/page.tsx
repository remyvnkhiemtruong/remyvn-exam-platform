import Link from 'next/link';
import Image from 'next/image';
import { ArrowRight, ArrowUpRight, CalendarDays, BookOpen, Check, Monitor } from 'lucide-react';
import { publicApi } from '@/lib/api';
import { ExamCard, Failure } from '@/components/common';
import type { ExamType, ExamSummary } from '@/lib/types';
export const dynamic = 'force-dynamic';
export default async function Home() {
  const [types, papers] = await Promise.all([
    publicApi<ExamType[]>('/exam-types')
      .then((value) => ({ value, failed: false }))
      .catch(() => ({ value: [] as ExamType[], failed: true })),
    Promise.allSettled(
      ['VSAT', 'VACT', 'HSCA', 'THPT', 'HSA', 'QDA'].map((code) =>
        publicApi<{ items: ExamSummary[] }>(`/exams?type=${code}&pageSize=2`),
      ),
    ),
  ]);
  const active = types.value.filter((type) => type.status === 'ACTIVE');
  const future = types.value.filter((type) => type.status !== 'ACTIVE');
  return (
    <>
      <section className="portal-hero">
        <div className="container portal-hero-grid">
          <div className="portal-hero-copy">
            <p className="portal-kicker">V-SAT · V-ACT · H-SCA · THPT · HSA · QDA</p>
            <h1>Luyện thi trên máy tính</h1>
            <p>
              Chọn kỳ thi, luyện đúng cấu trúc từng dạng câu hỏi và làm bài trong phòng thi mô
              phỏng. Tự động lưu bài làm và theo dõi kết quả sau mỗi lượt thi.
            </p>
            <div className="portal-actions">
              <a href="#exam-types" className="button button-primary">
                Chọn kỳ thi <ArrowRight size={18} />
              </a>
              <Link href="/exams" className="button button-secondary">
                Khám phá kho đề
              </Link>
            </div>
            <div className="portal-hero-notes">
              <span>
                <Check size={15} /> Tự động lưu bài
              </span>
              <span>
                <Check size={15} /> Đồng hồ mô phỏng
              </span>
              <span>
                <Check size={15} /> Chấm điểm tức thì
              </span>
            </div>
          </div>
          <figure className="portal-room-preview">
            <div className="preview-title">
              <span>
                <Monitor size={16} /> Bên trong phòng thi
              </span>
              <span>V-SAT</span>
            </div>
            <Image
              src="/images/vsat-room-preview.webp"
              alt="Ảnh chụp phòng luyện thi V-SAT của hệ thống: bảng Đúng/Sai, đồng hồ và thanh điều hướng câu hỏi."
              width={1400}
              height={754}
              sizes="(max-width: 800px) 100vw, 52vw"
              priority
            />
            <figcaption>Giao diện thực tế của hệ thống · nội dung làm quen</figcaption>
          </figure>
        </div>
      </section>
      <section id="exam-types" className="container portal-section">
        <div className="portal-section-heading">
          <div>
            <p className="portal-kicker">KỲ THI HỖ TRỢ</p>
            <h2>Chọn kỳ thi</h2>
          </div>
          <p>Mỗi kỳ thi có cấu trúc đề, thời gian và cách tính điểm riêng.</p>
        </div>
        {types.failed ? (
          <Failure />
        ) : (
          <>
            <div className="portal-exam-grid">
              {active.map((type, index) => (
                <article className="portal-exam-card" key={type.code}>
                  <div className="portal-card-top">
                    <span>0{index + 1}</span>
                    <span>Đang mở</span>
                  </div>
                  <h3>{type.name}</h3>
                  <h4>{type.fullName}</h4>
                  <p>{type.description}</p>
                  <dl>
                    <div>
                      <dt>Hình thức</dt>
                      <dd>Trên máy tính</dd>
                    </div>
                    <div>
                      <dt>Tham chiếu</dt>
                      <dd>{type.structureVersion?.match(/20\d{2}/)?.[0] ?? 'Xem hướng dẫn'}</dd>
                    </div>
                  </dl>
                  <Link href={`/${type.slug}`}>
                    Khám phá {type.name} <ArrowUpRight size={20} />
                  </Link>
                </article>
              ))}
            </div>
            {future.length > 0 && (
              <div className="portal-future-exams" id="other-exams">
                <span>Các kỳ thi khác</span>
                {future.map((type) => (
                  <div id={`exam-${type.slug}`} key={type.code}>
                    <strong>{type.name}</strong>
                    <span>
                      {type.status === 'MAINTENANCE' ? 'Đang bảo trì' : 'Đang phát triển'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </section>
      <section className="portal-papers-band">
        <div className="container portal-section">
          <div className="portal-section-heading">
            <div>
              <p className="portal-kicker">CẬP NHẬT MỚI NHẤT</p>
              <h2>Đề mới cập nhật</h2>
            </div>
            <Link className="text-link" href="/exams">
              Toàn bộ kho đề <ArrowRight size={17} />
            </Link>
          </div>
          <div className="portal-paper-columns">
            {papers.map((result, index) => {
              const codes = ['VSAT', 'VACT', 'HSCA', 'THPT', 'HSA', 'QDA'] as const;
              const labels = ['V-SAT', 'V-ACT', 'H-SCA', 'THPT', 'HSA', 'QDA'] as const;
              const code = codes[index]!;
              const label = labels[index]!;
              return (
                <section key={code} aria-label={`Đề ${label}`}>
                  <div className="portal-paper-heading">
                    <h3>{label}</h3>
                    <Link href={`/exams?type=${code}`}>
                      Xem tất cả <ArrowUpRight size={15} />
                    </Link>
                  </div>
                  {result.status === 'rejected' ? (
                    <Failure />
                  ) : result.value.items.length ? (
                    result.value.items.map((exam) => <ExamCard key={exam.id} exam={exam} />)
                  ) : (
                    <p className="portal-empty">Chưa có đề được phát hành.</p>
                  )}
                </section>
              );
            })}
          </div>
        </div>
      </section>
      <section className="container portal-section portal-guide-grid">
        <div>
          <p className="portal-kicker">TỪ CHỌN ĐỀ ĐẾN XEM KẾT QUẢ</p>
          <h2>
            Vào bài thi
            <br />
            trong ba bước
          </h2>
          <Link href="/help" className="text-link">
            Đọc hướng dẫn <ArrowRight size={17} />
          </Link>
        </div>
        <ol className="portal-steps">
          {[
            ['Chọn kỳ thi và đề', 'Xem cấu trúc, thời lượng và cách làm từng dạng câu hỏi.'],
            [
              'Đăng nhập và làm bài',
              'Dùng tài khoản được cấp. Theo dõi đồng hồ và trạng thái lưu bài.',
            ],
            [
              'Nộp bài và xem kết quả',
              'Xem điểm từng phần và tiếp tục luyện tập từ lịch sử cá nhân.',
            ],
          ].map(([title, description], i) => (
            <li key={title}>
              <span>0{i + 1}</span>
              <div>
                <h3>{title}</h3>
                <p>{description}</p>
              </div>
            </li>
          ))}
        </ol>
        <aside className="portal-quick-links">
          <CalendarDays size={25} />
          <h3>Lịch thi nội bộ</h3>
          <p>Kiểm tra lịch và hướng dẫn trước khi tham gia bài thi.</p>
          <Link href="/schedule" className="text-link">
            Xem lịch thi <ArrowRight size={17} />
          </Link>
          <hr />
          <BookOpen size={25} />
          <h3>Bài làm của bạn</h3>
          <p>Tiếp tục bài đang làm và xem lại kết quả đã nộp.</p>
          <Link href="/student" className="text-link">
            Mở bài làm cá nhân <ArrowRight size={17} />
          </Link>
        </aside>
      </section>
    </>
  );
}
