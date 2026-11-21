import { Check, Copy } from "lucide-react";
import { useState, type ReactNode } from "react";

interface MarkdownMessageProps {
  content: string;
}

export function MarkdownMessage({ content }: MarkdownMessageProps) {
  const blocks = splitCodeBlocks(content);

  return (
    <div className="space-y-2.5 text-[15px] leading-relaxed text-slate-100 break-words">
      {blocks.map((block, idx) =>
        block.type === "code" ? (
          <CodeBlock key={idx} language={block.language} code={block.value} />
        ) : (
          <ProseBlock key={idx} text={block.value} />
        )
      )}
    </div>
  );
}

type Segment =
  | { type: "text"; value: string }
  | { type: "code"; language: string; value: string };

function splitCodeBlocks(input: string): Segment[] {
  const segments: Segment[] = [];
  const regex = /```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(input)) !== null) {
    if (match.index > lastIndex) {
      const before = input.slice(lastIndex, match.index).trim();
      if (before) segments.push({ type: "text", value: before });
    }
    segments.push({
      type: "code",
      language: match[1] || "code",
      value: match[2].replace(/\n$/, ""),
    });
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < input.length) {
    const tail = input.slice(lastIndex).trim();
    if (tail) segments.push({ type: "text", value: tail });
  }

  if (segments.length === 0 && input.trim()) {
    segments.push({ type: "text", value: input });
  }

  return segments;
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="my-2 overflow-hidden rounded-2xl border border-white/10 bg-[#040B18]">
      <div className="flex items-center justify-between border-b border-white/8 bg-white/[0.03] px-3.5 py-2">
        <span className="font-mono text-xs text-slate-400">{language}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-slate-300 hover:bg-white/10 hover:text-white transition-colors"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5 text-emerald-300" />
              <span className="text-emerald-300">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 font-mono text-xs leading-relaxed text-sky-100">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function ProseBlock({ text }: { text: string }) {
  const lines = text.split("\n");
  const elements: ReactNode[] = [];
  let listItems: string[] = [];
  let listOrdered = false;

  const flushList = (keyPrefix: string) => {
    if (listItems.length === 0) return;
    const Tag = listOrdered ? "ol" : "ul";
    elements.push(
      <Tag
        key={`${keyPrefix}_list`}
        className={`space-y-1 pl-5 ${
          listOrdered ? "list-decimal" : "list-disc"
        } text-slate-100`}
      >
        {listItems.map((item, idx) => (
          <li key={idx}>{renderInline(item)}</li>
        ))}
      </Tag>
    );
    listItems = [];
  };

  lines.forEach((rawLine, idx) => {
    const line = rawLine.trim();
    if (!line) {
      flushList(`empty_${idx}`);
      return;
    }

    const bulletMatch = /^[-*]\s+(.+)$/.exec(line);
    const orderedMatch = /^\d+\.\s+(.+)$/.exec(line);

    if (bulletMatch) {
      if (listItems.length > 0 && listOrdered) flushList(`switch_${idx}`);
      listOrdered = false;
      listItems.push(bulletMatch[1]);
      return;
    }

    if (orderedMatch) {
      if (listItems.length > 0 && !listOrdered) flushList(`switch_${idx}`);
      listOrdered = true;
      listItems.push(orderedMatch[1]);
      return;
    }

    flushList(`line_${idx}`);

    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      elements.push(
        <p
          key={`h_${idx}`}
          className={`font-display font-semibold text-white ${
            level === 1 ? "text-lg" : level === 2 ? "text-base" : "text-[15px]"
          }`}
        >
          {renderInline(headingMatch[2])}
        </p>
      );
      return;
    }

    elements.push(<p key={`p_${idx}`}>{renderInline(line)}</p>);
  });

  flushList("end");

  return <div className="space-y-2">{elements}</div>;
}

function renderInline(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const tokenRegex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("`") && token.endsWith("`")) {
      parts.push(
        <code
          key={keyIdx++}
          className="rounded-md bg-white/10 px-1.5 py-0.5 font-mono text-[13px] text-sky-200"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith("**") && token.endsWith("**")) {
      parts.push(
        <strong key={keyIdx++} className="font-semibold text-white">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith("*") && token.endsWith("*")) {
      parts.push(
        <em key={keyIdx++} className="italic text-slate-200">
          {token.slice(1, -1)}
        </em>
      );
    }
    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }

  return parts;
}
