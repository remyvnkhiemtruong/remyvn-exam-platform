import katex from 'katex';
import type { RichContent } from '@/lib/types';
export function Content({ value }: { value: RichContent }) {
  return (
    <>
      <span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{value.text}</span>
      {value.formula && (
        <span
          className="exam-formula"
          dangerouslySetInnerHTML={{
            __html: katex.renderToString(value.formula, { throwOnError: false, trust: false }),
          }}
        />
      )}
      {value.table && (
        <div className="exam-table-scroll" role="region" aria-label="Bảng dữ liệu" tabIndex={0}>
          <table>
            <tbody>
              {value.table.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <td key={j}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {value.image && <img src={value.image.src} alt={value.image.alt} loading="lazy" />}
    </>
  );
}
