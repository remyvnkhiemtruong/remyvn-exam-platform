import Link from 'next/link';
import {
  ArrowRight,
  ArrowUpRight,
  Clock3,
  Sigma,
  BookOpen,
  Languages,
  Atom,
  FlaskConical,
  Dna,
  Landmark,
  Globe,
} from 'lucide-react';
import { publicApi } from '@/lib/api';
import { PageHeading, Failure } from '@/components/common';
import type { Subject } from '../../../../../../packages/types/src/index.ts';
export const dynamic = 'force-dynamic';
const icons = { Sigma, BookOpen, Languages, Atom, FlaskConical, Dna, Landmark, Globe };
export default async function VSAT() {
  let subjects: Subject[] = [];
  let failed = false;
  try {
    subjects = await publicApi<Subject[]>('/exam-types/VSAT/subjects');
  } catch {
    failed = true;
  }
  return (
    <div className="container vsat-hub">
      <div className="breadcrumb">
        <Link href="/">Trang chủ</Link>
        <span>/</span> V-SAT
      </div>
      <section className="vsat-intro">
        <div>
          <PageHeading
            eyebrow="ĐÁNH GIÁ ĐẦU VÀO ĐẠI HỌC"
            title="Làm quen đề thi V-SAT"
            description="Chọn môn để xem đề làm quen (không phải bộ đề thi thử đầy đủ)."
          />
          <div className="hero-actions">
            <Link className="button button-primary" href="/vsat/exams">
              Xem đề làm quen <ArrowRight size={17} />
            </Link>
            <Link className="text-link" href="/student">
              Trạng thái &amp; lịch sử làm bài <ArrowRight size={17} />
            </Link>
            <Link className="text-link" href="/help#question-types">
              Hướng dẫn làm bài <ArrowUpRight size={17} />
            </Link>
          </div>
        </div>
        <aside className="vsat-facts">
          <p className="eyebrow">V-SAT 2026</p>
          <dl>
            <div>
              <dt>Hình thức</dt>
              <dd>Thi trên máy tính</dd>
            </div>
            <div>
              <dt>Môn thi độc lập</dt>
              <dd>08 môn</dd>
            </div>
            <div>
              <dt>Điểm tối đa</dt>
              <dd>150 điểm / môn</dd>
            </div>
            <div>
              <dt>Thời gian</dt>
              <dd>60–90 phút</dd>
            </div>
          </dl>
          <a
            href="https://vsat.ctu.edu.vn/gioi-thieu"
            target="_blank"
            rel="noreferrer"
            className="text-link"
          >
            Nguồn: Đại học Cần Thơ <ArrowUpRight size={14} />
          </a>
        </aside>
      </section>
      <ol className="practice-steps" aria-label="Các bước làm bài">
        <li>
          <span>1</span>
          <div>
            <strong>Chọn môn và đề</strong>
            <p>Xem số câu, thời gian và cấu trúc.</p>
          </div>
        </li>
        <li>
          <span>2</span>
          <div>
            <strong>Bắt đầu làm bài</strong>
            <p>Bài làm được lưu tự động.</p>
          </div>
        </li>
        <li>
          <span>3</span>
          <div>
            <strong>Xem kết quả</strong>
            <p>Tự luận Ngữ văn hiển thị chờ chấm.</p>
          </div>
        </li>
      </ol>
      <section className="vsat-structure section">
        <div>
          <p className="eyebrow">CẤU TRÚC ĐỀ</p>
          <h2>Bốn phần thi</h2>
          <p>Xem cách trả lời từng dạng câu hỏi.</p>
          <Link className="text-link" href="/help#question-types">
            Cách trả lời <ArrowRight size={16} />
          </Link>
        </div>
        <div className="structure-table">
          <div>
            <span>01</span>
            <strong>Đúng / Sai</strong>
            <span>9 câu · 54 điểm</span>
          </div>
          <div>
            <span>02</span>
            <strong>Bốn lựa chọn</strong>
            <span>6 câu · 36 điểm</span>
          </div>
          <div>
            <span>03</span>
            <strong>Ghép hợp</strong>
            <span>5 câu · 30 điểm</span>
          </div>
          <div>
            <span>04</span>
            <strong>Trả lời ngắn / Viết luận</strong>
            <span>30 điểm</span>
          </div>
          <p>Ngữ văn: 1 bài viết luận, chấm thủ công. Các môn còn lại: 5 câu trả lời ngắn.</p>
        </div>
      </section>
      <section className="section" id="mon-hoc">
        <div className="section-title">
          <div>
            <p className="eyebrow">MÔN HỌC</p>
            <h2>Chọn môn</h2>
          </div>
        </div>
        {failed ? (
          <Failure />
        ) : (
          <div className="subject-grid">
            {subjects.map((s) => {
              const Icon = icons[s.icon as keyof typeof icons] ?? BookOpen;
              return (
                <Link className={`subject subject-${s.slug}`} href={`/vsat/${s.slug}`} key={s.slug}>
                  <div className="subject-top">
                    <Icon size={27} strokeWidth={1.5} />
                    <ArrowUpRight size={18} />
                  </div>
                  <h3>{s.name}</h3>
                  <p>
                    <Clock3 size={14} />
                    {s.minutes} phút <span>·</span> {s.questionCount} câu
                  </p>
                  <div className="subject-bottom">
                    <span>{s.examCount ?? 0} đề hiện có</span>
                    <span>{s.maxPoints} điểm</span>
                  </div>
                  <div className="subject-cta">
                    {s.examCount ? 'Xem đề' : 'Xem môn học'} <ArrowRight size={17} />
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
