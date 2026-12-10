import React from 'react';

/**
 * Renders markdown written by the AI, the problem-statement generator or a user: headings, bullet and numbered
 * lists, block quotes, pipe tables, code blocks, rules, and inline **bold**, *italic*, `code` and [links](https://…).
 *
 * Everything is built as React elements (never innerHTML), so text from a model or a file cannot inject markup.
 * Only http(s) and mailto links become anchors. `compact` tightens spacing for chat bubbles and cards.
 */

const INLINE_RE = /(\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`|\[[^\]\n]+\]\((?:https?:\/\/|mailto:)[^)\s]+\)|(?<![\w*])\*[^*\n]+\*(?![\w*])|(?<![\w_])_[^_\n]+_(?![\w_]))/g;

export function renderInline(text: string, keyPrefix = 'i'): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(INLINE_RE)) {
    const idx = m.index ?? 0;
    if (idx > last) nodes.push(text.slice(last, idx));
    const tok = m[0];
    const key = `${keyPrefix}-${n++}`;
    if (tok.startsWith('**') || tok.startsWith('__')) {
      nodes.push(
        <strong key={key} className="font-semibold text-slate-900 dark:text-white">
          {renderInline(tok.slice(2, -2), key)}
        </strong>
      );
    } else if (tok.startsWith('`')) {
      nodes.push(
        <code key={key} className="px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[0.9em] font-mono text-slate-700 dark:text-slate-200 break-words">
          {tok.slice(1, -1)}
        </code>
      );
    } else if (tok.startsWith('[')) {
      const label = tok.slice(1, tok.indexOf(']('));
      const href = tok.slice(tok.indexOf('](') + 2, -1);
      nodes.push(
        <a key={key} href={href} target="_blank" rel="noopener noreferrer" className="text-[#2C6FA8] dark:text-sky-300 underline underline-offset-2">
          {label}
        </a>
      );
    } else {
      nodes.push(<em key={key}>{renderInline(tok.slice(1, -1), key)}</em>);
    }
    last = idx + tok.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

type Block =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'para'; lines: string[] }
  | { kind: 'list'; ordered: boolean; start: number; items: { text: string; depth: number }[] }
  | { kind: 'quote'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'table'; header: string[]; rows: string[][] }
  | { kind: 'rule' };

const BULLET_RE = /^(\s*)([-*+•])\s+(.*)$/;
const ORDERED_RE = /^(\s*)(\d{1,3})[.)]\s+(.*)$/;
const splitRow = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) blocks.push({ kind: 'para', lines: para });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      flushPara();
      continue;
    }
    if (trimmed.startsWith('```')) {
      flushPara();
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith('```'); i++) code.push(lines[i]);
      blocks.push({ kind: 'code', text: code.join('\n') });
      continue;
    }
    // "DASHBOARD 2: Trends" / "PAGE 3 - Details" lines in a brief are page headings.
    if (/^(DASHBOARD|PAGE|REPORT PAGE)\s*\d+\s*[:.\-–]/i.test(trimmed)) {
      flushPara();
      blocks.push({ kind: 'heading', level: 3, text: trimmed });
      continue;
    }
    const h = trimmed.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      flushPara();
      blocks.push({ kind: 'heading', level: h[1].length, text: h[2].replace(/\s*#+\s*$/, '') });
      continue;
    }
    if (/^([-*_])(\s*\1){2,}$/.test(trimmed)) {
      flushPara();
      blocks.push({ kind: 'rule' });
      continue;
    }
    // Pipe table: header row followed by a |---|---| separator.
    if (trimmed.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(lines[i + 1])) {
      flushPara();
      const header = splitRow(trimmed);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(splitRow(lines[i]));
      i--;
      blocks.push({ kind: 'table', header, rows });
      continue;
    }
    if (trimmed.startsWith('>')) {
      flushPara();
      const q: string[] = [trimmed.replace(/^>\s?/, '')];
      while (i + 1 < lines.length && lines[i + 1].trim().startsWith('>')) q.push(lines[++i].trim().replace(/^>\s?/, ''));
      blocks.push({ kind: 'quote', text: q.join(' ') });
      continue;
    }
    const b = line.match(BULLET_RE);
    const o = line.match(ORDERED_RE);
    if (b || o) {
      flushPara();
      const ordered = Boolean(o && !b);
      const items: { text: string; depth: number }[] = [];
      const start = o && !b ? Number(o[2]) : 1;
      for (; i < lines.length; i++) {
        const l = lines[i];
        const mb = l.match(BULLET_RE);
        const mo = l.match(ORDERED_RE);
        const m = ordered ? mo || (mb && mb[1].length >= 2 ? mb : null) : mb || (mo && mo[1].length >= 2 ? mo : null);
        if (m) {
          items.push({ text: m[3], depth: Math.min(3, Math.floor(m[1].replace(/\t/g, '  ').length / 2)) });
        } else if (l.trim() && /^\s{2,}\S/.test(l) && items.length) {
          items[items.length - 1].text += ` ${l.trim()}`; // wrapped continuation line
        } else {
          break;
        }
      }
      i--;
      blocks.push({ kind: 'list', ordered, start, items });
      continue;
    }
    para.push(trimmed);
  }
  flushPara();
  return blocks;
}

export const MarkdownView: React.FC<{ text: string | null | undefined; className?: string; compact?: boolean }> = ({ text, className, compact }) => {
  const blocks = React.useMemo(() => parseBlocks(String(text ?? '')), [text]);
  const gap = compact ? 'space-y-1.5' : 'space-y-2.5';
  const headingCls = (level: number) =>
    level <= 1
      ? `${compact ? 'text-[14px]' : 'text-lg'} font-extrabold text-slate-900 dark:text-white`
      : level === 2
        ? `${compact ? 'text-[13px]' : 'text-[15px]'} font-bold text-slate-900 dark:text-white ${compact ? 'pt-1' : 'pt-2 border-b border-slate-200 dark:border-slate-800 pb-1'}`
        : `${compact ? 'text-[12.5px]' : 'text-[13.5px]'} font-bold text-slate-800 dark:text-slate-100 pt-1`;
  return (
    <div className={`${gap} break-words ${className || ''}`}>
      {blocks.map((b, bi) => {
        const k = `b${bi}`;
        switch (b.kind) {
          case 'heading': {
            const Tag = (`h${Math.min(6, b.level + 1)}` as unknown) as 'h2';
            return (
              <Tag key={k} className={headingCls(b.level)}>
                {renderInline(b.text, k)}
              </Tag>
            );
          }
          case 'para':
            return (
              <p key={k} className="leading-relaxed">
                {b.lines.map((l, li) => (
                  <React.Fragment key={li}>
                    {li > 0 && <br />}
                    {renderInline(l, `${k}-${li}`)}
                  </React.Fragment>
                ))}
              </p>
            );
          case 'list': {
            const ListTag = b.ordered ? 'ol' : 'ul';
            return (
              <ListTag key={k} start={b.ordered ? b.start : undefined} className={`${b.ordered ? 'list-decimal' : 'list-disc'} pl-5 ${compact ? 'space-y-0.5' : 'space-y-1'} marker:text-slate-400`}>
                {b.items.map((it, ii) => (
                  <li key={`${k}-${ii}`} className="leading-relaxed" style={it.depth ? { marginLeft: `${it.depth * 1.1}rem` } : undefined}>
                    {renderInline(it.text, `${k}-${ii}`)}
                  </li>
                ))}
              </ListTag>
            );
          }
          case 'quote':
            return (
              <blockquote key={k} className="border-l-2 border-indigo-300 dark:border-indigo-500/50 pl-3 italic text-slate-600 dark:text-slate-300">
                {renderInline(b.text, k)}
              </blockquote>
            );
          case 'code':
            return (
              <pre key={k} className="rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-2.5 font-mono text-[11px] whitespace-pre-wrap overflow-x-auto">
                {b.text}
              </pre>
            );
          case 'table':
            return (
              <div key={k} className="overflow-x-auto">
                <table className="min-w-full text-[0.95em] border-collapse">
                  <thead>
                    <tr>
                      {b.header.map((h, hi) => (
                        <th key={hi} className="text-left font-semibold px-2 py-1 border-b border-slate-300 dark:border-slate-700">
                          {renderInline(h, `${k}-h${hi}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, ri) => (
                      <tr key={ri} className="odd:bg-slate-50/60 dark:odd:bg-slate-800/30">
                        {r.map((c, ci) => (
                          <td key={ci} className="px-2 py-1 border-b border-slate-100 dark:border-slate-800 align-top">
                            {renderInline(c, `${k}-${ri}-${ci}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'rule':
            return <hr key={k} className="border-slate-200 dark:border-slate-800" />;
          default:
            return null;
        }
      })}
    </div>
  );
};
