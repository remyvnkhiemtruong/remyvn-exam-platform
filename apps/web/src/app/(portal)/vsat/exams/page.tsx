import { publicApi } from '@/lib/api';
import { PageHeading, Failure } from '@/components/common';
import { Catalog } from '@/features/exam-catalog/catalog';
import type { Subject } from '../../../../../../../packages/types/src/index.ts';
export const dynamic = 'force-dynamic';
export default async function ExamsPage() {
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
  return (
    <div className="container section">
      <PageHeading
        eyebrow="LUYỆN TẬP THEO ĐỀ"
        title="Kho đề V-SAT"
        description="Tìm đề theo môn học, năm áp dụng và hình thức luyện tập."
      />
      <Catalog subjects={subjects} />
    </div>
  );
}
