'use client';
import type { RichContent as RichContentData } from '@/lib/types';
import { RichContent } from '@/exam-clients/vsat/versions/2027/renderers/rich-content';

export function Content({ value }: { value: RichContentData }) {
  return (
    <span className="sectioned-rich-wrap" style={{ display: 'block', minWidth: 0, flex: 1 }}>
      <RichContent content={value} />
    </span>
  );
}
