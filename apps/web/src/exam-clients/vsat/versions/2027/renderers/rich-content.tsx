import katex from 'katex';
import type { RichContent as Content } from '@/lib/types';
export function RichContent({ content }: { content: Content }) {
  return (
    <>
      <span className="rich-text">{content.text}</span>
      {content.formula && (
        <span
          className="formula"
          dangerouslySetInnerHTML={{
            __html: katex.renderToString(content.formula, {
              throwOnError: false,
              trust: false,
              strict: 'warn',
              output: 'htmlAndMathml',
            }),
          }}
        />
      )}
      {content.image?.src.startsWith('/images/') && (
        <img src={content.image.src} alt={content.image.alt} loading="lazy" />
      )}
      {content.table && (
        <div className="table-scroll">
          <table>
            <tbody>
              {content.table.map((row, i) => (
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
    </>
  );
}
