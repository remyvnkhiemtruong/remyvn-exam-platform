import Link from 'next/link';
import { PageHeading } from '@/components/common';
export default function Schedule() {
  return (
    <div className="container section narrow">
      <PageHeading
        eyebrow="LỊCH THI"
        title="Chưa có lịch thi"
        description="Chưa có lịch thi nội bộ được công bố trên trang này. Bạn có thể chọn đề để luyện tập."
      />
      <Link className="button button-primary" href="/exams">
        Khám phá kho đề
      </Link>
    </div>
  );
}
