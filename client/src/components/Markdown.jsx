import React from 'react';

const LINK_RE = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;

function inlineNodes(text, keyPrefix) {
  const nodes = [];
  let rest = text;
  let key = 0;
  const push = (node) => {
    nodes.push(React.cloneElement(node, { key: `${keyPrefix}-${key++}` }));
  };

  while (rest.length) {
    const code = rest.indexOf('`');
    const bold = rest.indexOf('**');
    const italic = rest.indexOf('*');
    const link = rest.search(LINK_RE);
    LINK_RE.lastIndex = 0;

    const candidates = [code, bold, italic, link].filter((i) => i >= 0);
    if (!candidates.length) {
      nodes.push(rest);
      break;
    }
    const next = Math.min(...candidates);
    if (next > 0) nodes.push(rest.slice(0, next));
    rest = rest.slice(next);

    if (rest.startsWith('`')) {
      const end = rest.indexOf('`', 1);
      if (end === -1) {
        nodes.push(rest);
        break;
      }
      nodes.push(<code key={`${keyPrefix}-c${key++}`}>{rest.slice(1, end)}</code>);
      rest = rest.slice(end + 1);
      continue;
    }
    if (rest.startsWith('**')) {
      const end = rest.indexOf('**', 2);
      if (end === -1) {
        nodes.push(rest);
        break;
      }
      nodes.push(<strong key={`${keyPrefix}-b${key++}`}>{rest.slice(2, end)}</strong>);
      rest = rest.slice(end + 2);
      continue;
    }
    if (rest.startsWith('*')) {
      const end = rest.indexOf('*', 1);
      if (end === -1) {
        nodes.push(rest);
        break;
      }
      nodes.push(<em key={`${keyPrefix}-i${key++}`}>{rest.slice(1, end)}</em>);
      rest = rest.slice(end + 1);
      continue;
    }
    const match = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/.exec(rest);
    if (match) {
      push(
        <a key="" href={match[2]} target="_blank" rel="noreferrer noopener">
          {match[1]}
        </a>,
      );
      rest = rest.slice(match[0].length);
      continue;
    }
    nodes.push(rest[0]);
    rest = rest.slice(1);
  }
  return nodes;
}

function renderBlocks(text) {
  const blocks = [];
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];

    const fence = /^```(\w+)?\s*$/.exec(line.trim());
    if (fence) {
      const lang = fence[1] || '';
      const buffer = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        buffer.push(lines[i]);
        i += 1;
      }
      i += 1;
      const code = buffer.join('\n');
      blocks.push(
        <div className="code-block" key={`cb-${key++}`}>
          <div className="code-head">
            <span>{lang || 'code'}</span>
            <button
              type="button"
              className="ghost tiny"
              onClick={() => navigator.clipboard?.writeText(code)}
            >
              Copy
            </button>
          </div>
          <pre>
            <code>{code}</code>
          </pre>
        </div>,
      );
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = Math.min(6, heading[1].length + 1);
      const Tag = `h${level}`;
      blocks.push(<Tag key={`h-${key++}`}>{inlineNodes(heading[2], `h${key}`)}</Tag>);
      i += 1;
      continue;
    }

    if (/^>\s?/.test(line)) {
      const buffer = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        buffer.push(lines[i].replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push(
        <blockquote key={`q-${key++}`}>{inlineNodes(buffer.join(' '), `q${key}`)}</blockquote>,
      );
      continue;
    }

    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${key++}`}>
          {items.map((item, index) => (
            <li key={index}>{inlineNodes(item, `li${key}-${index}`)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+[.)]\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ol key={`ol-${key++}`}>
          {items.map((item, index) => (
            <li key={index}>{inlineNodes(item, `oli${key}-${index}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    if (/^(-{3,}|\*{3,})$/.test(line.trim())) {
      blocks.push(<hr key={`hr-${key++}`} />);
      i += 1;
      continue;
    }

    const paragraph = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i].trim()) &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+[.)]\s+/.test(lines[i])
    ) {
      paragraph.push(lines[i]);
      i += 1;
    }
    blocks.push(<p key={`p-${key++}`}>{inlineNodes(paragraph.join(' '), `p${key}`)}</p>);
  }

  return blocks;
}

export default function Markdown({ text }) {
  return <div className="markdown">{renderBlocks(text)}</div>;
}
