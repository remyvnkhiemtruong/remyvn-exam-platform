'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search, SlidersHorizontal, ArrowLeft, ArrowRight } from 'lucide-react';
import { api } from '@/lib/api';
import { Empty, ExamCard, Failure } from '@/components/common';
import type { ExamSummary, Subject } from '../../../../../packages/types/src/index.ts';
export function Catalog({
  subject,
  subjects,
  examType = 'VSAT',
}: {
  subject?: Subject;
  subjects: Subject[];
  examType?: 'VSAT' | 'VACT' | 'HSCA' | 'THPT' | 'HSA' | 'QDA';
}) {
  const [filters, setFilters] = useState({
      q: '',
      subject: subject?.slug ?? '',
      year: '',
      kind: '',
      difficulty: '',
      sort: 'newest',
    }),
    [page, setPage] = useState(1),
    [search, setSearch] = useState('');
  const params = new URLSearchParams({ page: String(page), pageSize: '8' });
  params.set('type', examType);
  for (const [k, v] of Object.entries(filters)) if (v) params.set(k, v);
  const result = useQuery({
    queryKey: ['exams', params.toString()],
    queryFn: () =>
      api<{ items: ExamSummary[]; total: number; page: number; pageSize: number }>(
        `/exams?${params}`,
      ),
  });
  function set(k: keyof typeof filters, v: string) {
    setFilters((f) => ({ ...f, [k]: v }));
    setPage(1);
  }
  return (
    <>
      {!subject && subjects.length > 0 && (
        <nav className="subject-picker" aria-label="Chọn môn để lọc đề">
          {[{ slug: '', name: 'Tất cả môn' }, ...subjects].map((s) => (
            <button
              type="button"
              key={s.slug}
              aria-pressed={filters.subject === s.slug}
              onClick={() => set('subject', s.slug)}
            >
              {s.name}
            </button>
          ))}
        </nav>
      )}
      <form
        className="catalog-filters"
        onSubmit={(e) => {
          e.preventDefault();
          set('q', search);
        }}
      >
        <div className="search-box">
          <Search size={19} />
          <input
            aria-label="Tìm kiếm đề thi"
            placeholder="Tìm theo tên đề thi..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button type="submit">Tìm kiếm</button>
        </div>
        <details className="advanced-filters">
          <summary>
            <SlidersHorizontal size={17} aria-hidden="true" /> Lọc theo năm, loại đề và độ khó
            {[filters.year, filters.kind, filters.difficulty].filter(Boolean).length > 0 && (
              <span className="status-badge status-badge-progress">
                {[filters.year, filters.kind, filters.difficulty].filter(Boolean).length}
              </span>
            )}
          </summary>
          <div className="filter-row">
            {!subject && subjects.length > 0 && (
              <label>
                Môn học
                <select value={filters.subject} onChange={(e) => set('subject', e.target.value)}>
                  <option value="">Tất cả môn</option>
                  {subjects.map((s) => (
                    <option key={s.slug} value={s.slug}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              Năm
              <select value={filters.year} onChange={(e) => set('year', e.target.value)}>
                <option value="">Tất cả năm</option>
                {[2025, 2026, 2027].map((y) => (
                  <option key={y}>{y}</option>
                ))}
              </select>
            </label>
            <label>
              Loại đề
              <select value={filters.kind} onChange={(e) => set('kind', e.target.value)}>
                <option value="">Tất cả loại đề</option>
                <option value="ILLUSTRATION">Đề minh họa</option>
                <option value="PRACTICE">Đề luyện tập</option>
                <option value="MOCK">Đề thi thử</option>
                <option value="INTERNAL">Đề nội bộ</option>
                <option value="OFFICIAL">Đề chính thức</option>
              </select>
            </label>
            <label>
              Độ khó
              <select
                value={filters.difficulty}
                onChange={(e) => set('difficulty', e.target.value)}
              >
                <option value="">Mọi mức độ</option>
                <option value="BASIC">Cơ bản</option>
                <option value="STANDARD">Tiêu chuẩn</option>
                <option value="ADVANCED">Nâng cao</option>
              </select>
            </label>
            <label>
              Sắp xếp
              <select value={filters.sort} onChange={(e) => set('sort', e.target.value)}>
                <option value="newest">Mới cập nhật</option>
                <option value="oldest">Cũ nhất</option>
              </select>
            </label>
          </div>
        </details>
      </form>
      <div aria-live="polite" className="catalog-count">
        {result.data
          ? `${result.data.total} đề thi phù hợp`
          : result.isPending
            ? 'Đang tải danh sách đề...'
            : ''}
        {Object.entries(filters).some(([k, v]) => k !== 'sort' && k !== 'subject' && v) ||
        (!subject && filters.subject) ? (
          <button
            type="button"
            className="clear-filters"
            onClick={() => {
              setSearch('');
              setFilters({
                q: '',
                subject: subject?.slug ?? '',
                year: '',
                kind: '',
                difficulty: '',
                sort: 'newest',
              });
              setPage(1);
            }}
          >
            Xóa bộ lọc
          </button>
        ) : null}
      </div>
      {result.isPending && (
        <div className="skeleton-list" role="status" aria-busy="true" aria-label="Đang tìm đề phù hợp">
          <div className="skeleton-row" />
          <div className="skeleton-row" />
          <div className="skeleton-row" />
        </div>
      )}
      {result.isError ? (
        <Failure message={result.error.message} onRetry={() => void result.refetch()} />
      ) : result.data?.items.length ? (
        <div className="exam-list">
          {result.data.items.map((e) => (
            <ExamCard key={e.id} exam={e} />
          ))}
        </div>
      ) : (
        !result.isPending && (
          <Empty
            action={
              Object.entries(filters).some(([k, v]) => k !== 'sort' && k !== 'subject' && v) ||
              (!subject && filters.subject) ? (
                <button
                  type="button"
                  className="button button-secondary button-small"
                  onClick={() => {
                    setSearch('');
                    setFilters({
                      q: '',
                      subject: subject?.slug ?? '',
                      year: '',
                      kind: '',
                      difficulty: '',
                      sort: 'newest',
                    });
                    setPage(1);
                  }}
                >
                  Xóa bộ lọc
                </button>
              ) : undefined
            }
          />
        )
      )}
      {result.data && result.data.total > 8 && (
        <nav className="pagination" aria-label="Phân trang">
          <button
            type="button"
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
            aria-label="Trang trước"
          >
            <ArrowLeft size={18} aria-hidden="true" />
          </button>
          <span>
            Trang {page} / {Math.ceil(result.data.total / 8)}
          </span>
          <button
            type="button"
            disabled={page * 8 >= result.data.total}
            onClick={() => setPage(page + 1)}
            aria-label="Trang sau"
          >
            <ArrowRight size={18} />
          </button>
        </nav>
      )}
    </>
  );
}
