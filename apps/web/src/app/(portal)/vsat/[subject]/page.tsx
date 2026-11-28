import { notFound } from 'next/navigation';
import Link from 'next/link';
import { publicApi } from '@/lib/api';
import { PageHeading, Failure } from '@/components/common';
import { Catalog } from '@/features/exam-catalog/catalog';
import type { Subject } from '../../../../../../../packages/types/src/index.ts';
export const dynamic = 'force-dynamic';
export default async function SubjectPage({ params }: { params: Promise<{ subject: string }> }) {
  const { subject: slug } = await params;
  let subjects: Subject[];
  try {
    subjects = await publicApi('/exam-types/VSAT/subjects');
  } catch {
    return (
      <div className="container section">
        <Failure />
      </div>
    );
  }
  const subject = subjects.find((s) => s.slug === slug);
  if (!subject) notFound();
  return (
    <div className="container section">
      <div className="breadcrumb">
        <Link href="/vsat">V-SAT</Link>
        <span>/</span>
        {subject.name}
      </div>
      <PageHeading
        eyebrow="KHO ĐỀ V-SAT"
        title={`Luyện thi ${subject.name}`}
        description={`${subject.minutes} phút · ${subject.questionCount} câu · ${subject.maxPoints} điểm. Chọn đề để làm bài.`}
      />
      <Catalog subject={subject} subjects={subjects} />
    </div>
  );
}
