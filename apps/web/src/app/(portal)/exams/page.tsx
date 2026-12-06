import Link from 'next/link';
import { publicApi } from '@/lib/api';
import { Catalog } from '@/features/exam-catalog/catalog';
import { Failure, PageHeading } from '@/components/common';
import type { Subject } from '@/lib/types';

const EXAM_TABS = [
  ['VSAT', 'V-SAT'],
  ['VACT', 'V-ACT'],
  ['HSCA', 'H-SCA'],
  ['THPT', 'THPT'],
  ['HSA', 'HSA'],
  ['QDA', 'QDA'],
] as const;

type ValidType = (typeof EXAM_TABS)[number][0];

export default async function ExamBank({
  searchParams,
}: {
  searchParams: Promise<{ type?: string; subject?: string }>;
}) {
  const sp = await searchParams;
  const reqType = (sp.type ?? 'VSAT').toUpperCase();
  const validCodes = EXAM_TABS.map(([c]) => c) as readonly string[];
  const type: ValidType = validCodes.includes(reqType) ? (reqType as ValidType) : 'VSAT';

  let subjects: Subject[] = [];
  let failed = false;
  if (type === 'VSAT' || type === 'HSCA' || type === 'THPT') {
    try {
      subjects = await publicApi<Subject[]>(`/exam-types/${type}/subjects`);
    } catch {
      failed = true;
    }
  }
  const initialSubject = sp.subject ? subjects.find((s) => s.slug === sp.subject) : undefined;

  return (
    <div className="container section">
      <PageHeading
        eyebrow="KHO ĐỀ"
        title="Chọn một đề để bắt đầu"
        description="Tìm theo kỳ thi, môn học và mục tiêu luyện tập."
      />
      <nav className="portal-exam-tabs" aria-label="Kỳ thi trong kho đề">
        {EXAM_TABS.map(([code, label]) => (
          <Link
            key={code}
            href={`/exams?type=${code}`}
            aria-current={type === code ? 'page' : undefined}
          >
            {label}
          </Link>
        ))}
      </nav>
      {failed ? (
        <Failure />
      ) : (
        <Catalog
          key={`${type}:${initialSubject?.slug ?? ''}`}
          examType={type}
          subjects={subjects}
          subject={initialSubject}
        />
      )}
    </div>
  );
}
