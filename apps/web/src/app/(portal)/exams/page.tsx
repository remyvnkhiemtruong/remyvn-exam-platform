import Link from 'next/link';
import { publicApi } from '@/lib/api';
import { Catalog } from '@/features/exam-catalog/catalog';
import { Failure, PageHeading } from '@/components/common';
import type { Subject } from '@/lib/types';
export default async function ExamBank({
  searchParams,
}: {
  searchParams: Promise<{ type?: string }>;
}) {
  const requested = (await searchParams).type;
  const type = requested === 'HSA' || requested === 'QDA' ? requested : 'VSAT';
  let subjects: Subject[] = [];
  let failed = false;
  if (type === 'VSAT')
    try {
      subjects = await publicApi<Subject[]>('/exam-types/VSAT/subjects');
    } catch {
      failed = true;
    }
  return (
    <div className="container section">
      <PageHeading
        eyebrow="KHO ĐỀ"
        title="Chọn một đề để bắt đầu"
        description="Tìm theo kỳ thi, môn học và mục tiêu luyện tập."
      />
      <nav className="portal-exam-tabs" aria-label="Kỳ thi trong kho đề">
        {[
          ['VSAT', 'V-SAT'],
          ['HSA', 'HSA'],
          ['QDA', 'QDA'],
        ].map(([code, label]) => (
          <Link
            key={code}
            href={`/exams?type=${code}`}
            aria-current={type === code ? 'page' : undefined}
          >
            {label}
          </Link>
        ))}
      </nav>
      {failed ? <Failure /> : <Catalog key={type} examType={type} subjects={subjects} />}
    </div>
  );
}
