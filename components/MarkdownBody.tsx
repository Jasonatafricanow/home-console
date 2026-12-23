"use client";

import { memo } from "react";
import ReactMarkdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";

/**
 * Markdown as the agents write it: GFM (tables, lists, code), single line breaks kept (chat replies rely on them),
 * links open in a new tab, raw HTML sanitized away.
 */
export const MarkdownBody = memo(function MarkdownBody({ children, isStreaming: _streaming }: { children: string; isStreaming?: boolean }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]} rehypePlugins={[rehypeSanitize]}
        components={{ a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" /> }}>
        {children}
      </ReactMarkdown>
    </div>
  );
});
