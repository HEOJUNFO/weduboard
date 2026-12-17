import { memo } from 'react';
import { renderMathHtml } from './math';

export const MathText = memo(function MathText({ text, className, as: Tag = 'div' }: { text: string; className?: string; as?: 'div' | 'span' }) {
  return <Tag className={`math ${className ?? ''}`} dangerouslySetInnerHTML={{ __html: renderMathHtml(text) }} />;
});
