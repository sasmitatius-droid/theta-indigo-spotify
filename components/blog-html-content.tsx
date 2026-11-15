'use client';

import { useState, useEffect } from 'react';
import ReactMarkdown from 'react-markdown';

function looksLikeHtml(content: string): boolean {
  return /<[a-z][\s\S]*>/i.test((content || '').trim());
}

export function BlogHtmlContent({ content, className = '' }: { content: string; className?: string }) {
  const [sanitizedHtml, setSanitizedHtml] = useState<string>('');

  useEffect(() => {
    if (content && looksLikeHtml(content)) {
      import('isomorphic-dompurify').then((DOMPurify) => {
        const safe = DOMPurify.default.sanitize(content, {
          ADD_TAGS: ['iframe'],
          ADD_ATTR: ['target', 'rel', 'class', 'style', 'allow', 'allowfullscreen', 'frameborder'],
        });
        setSanitizedHtml(safe);
      }).catch(() => {
        setSanitizedHtml(content);
      });
    }
  }, [content]);

  if (!content?.trim()) {
    return <p className="text-gray-500">Konten kosong.</p>;
  }

  if (looksLikeHtml(content)) {
    return (
      <div
        className={`blog-prose prose prose-indigo max-w-none text-gray-800 overflow-x-hidden ${className}`}
        dangerouslySetInnerHTML={{ __html: sanitizedHtml || content }}
      />
    );
  }

  return (
    <div className={`prose prose-indigo max-w-none text-gray-800 ${className}`}>
      <ReactMarkdown>{content}</ReactMarkdown>
    </div>
  );
}
