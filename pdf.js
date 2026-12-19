// Minimal Markdown → PDF writer (no dependencies). Supports # headings, paragraphs,
// - / * / 1. lists, > quotes, ``` code blocks, --- rules and **bold** lines.
// Uses the built-in Helvetica / Courier fonts, A4 pages, WinAnsi text.

const PAGE_W = 595.28, PAGE_H = 841.89, MARGIN = 56;
const WIN = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '™': 0x99 };

function encode(text) {
  let out = '';
  for (const ch of text.normalize('NFC')) {
    let c = ch.codePointAt(0);
    if (WIN[ch]) c = WIN[ch];
    else if (c === 0x2192) { out += '->'; continue; }
    else if (c === 0x2713 || c === 0x2714) { out += 'x'; continue; }
    else if (c > 0xff || (c < 0x20 && c !== 9)) c = 0x3f; // '?'
    if (c === 9) { out += '    '; continue; }
    const s = String.fromCharCode(c);
    out += s === '(' || s === ')' || s === '\\' ? '\\' + s : s;
  }
  return out;
}

// Approximate glyph widths (em units) good enough for wrapping.
function width(text, font, size) {
  if (font === 'F3') return text.length * 0.6 * size;
  let w = 0;
  for (const ch of text) {
    if ('il.,:;|!\'`'.includes(ch)) w += 0.25;
    else if ('fjtrI()[] '.includes(ch)) w += 0.32;
    else if ('mwMW@'.includes(ch)) w += 0.85;
    else if (ch >= 'A' && ch <= 'Z') w += 0.68;
    else w += 0.54;
  }
  return w * size * (font === 'F2' ? 1.07 : 1);
}

function wrap(text, font, size, maxW) {
  const lines = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      if (!word) continue;
      const next = line + word;
      if (width(next, font, size) <= maxW || !line.trim()) {
        if (width(next, font, size) > maxW && !line) { // one very long word: hard-break it
          let chunk = '';
          for (const ch of word) { if (width(chunk + ch, font, size) > maxW) { lines.push(chunk); chunk = ''; } chunk += ch; }
          line = chunk;
        } else line = next;
      } else { lines.push(line.trimEnd()); line = word.trimStart(); }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

const inline = (s) => s.replace(/\*\*(.+?)\*\*/g, '$1').replace(/__(.+?)__/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)');

export function markdownToPdf(markdown, { title = 'Document', author = '' } = {}) {
  const pages = []; let ops = []; let y = PAGE_H - MARGIN;
  const newPage = () => { if (ops.length) pages.push(ops); ops = []; y = PAGE_H - MARGIN; };
  const need = (h) => { if (y - h < MARGIN) newPage(); };
  const text = (s, x, font, size, gray = 0) => ops.push(`BT ${gray ? `${gray} g ` : '0 g '}/${font} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td (${encode(s)}) Tj ET`);
  const block = (s, { font = 'F1', size = 11, indent = 0, gap = 6, lead = 1.4, bullet = null, gray = 0 } = {}) => {
    const lines = wrap(s, font, size, PAGE_W - 2 * MARGIN - indent);
    lines.forEach((ln, i) => {
      need(size * lead); y -= size * lead;
      if (i === 0 && bullet) text(bullet, MARGIN + indent - 14, 'F1', size, gray);
      text(ln, MARGIN + indent, font, size, gray);
    });
    y -= gap;
  };

  const src = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
  let para = [];
  const flush = () => { if (para.length) { block(inline(para.join(' '))); para = []; } };
  for (let i = 0; i < src.length; i++) {
    const line = src[i];
    if (/^```/.test(line)) {
      flush(); const code = [];
      while (++i < src.length && !/^```/.test(src[i])) code.push(src[i]);
      const lines = code.flatMap((l) => wrap(l || ' ', 'F3', 9.5, PAGE_W - 2 * MARGIN - 16));
      for (const l of lines) { need(13); y -= 13; ops.push(`0.95 g ${MARGIN} ${(y - 3).toFixed(2)} ${PAGE_W - 2 * MARGIN} 13 re f`); text(l, MARGIN + 8, 'F3', 9.5, 0.15); }
      y -= 8; continue;
    }
    let m;
    if (!line.trim()) { flush(); continue; }
    if ((m = line.match(/^(#{1,6})\s+(.*)$/))) {
      flush(); const size = [20, 16, 13.5, 12, 11, 11][m[1].length - 1];
      y -= m[1].length === 1 ? 6 : 4; block(inline(m[2]), { font: 'F2', size, gap: 4, lead: 1.3 }); continue;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { flush(); need(14); y -= 7; ops.push(`0.8 G 0.6 w ${MARGIN} ${y.toFixed(2)} m ${PAGE_W - MARGIN} ${y.toFixed(2)} l S`); y -= 9; continue; }
    if ((m = line.match(/^(\s*)([-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/))) {
      flush(); const depth = Math.min(Math.floor(m[1].length / 2), 4);
      const box = m[3] != null ? (m[3].trim() ? '[x] ' : '[ ] ') : '';
      block(box + inline(m[4]), { indent: 18 + depth * 16, gap: 2, bullet: /\d/.test(m[2]) ? m[2] : '•' });
      continue;
    }
    if ((m = line.match(/^>\s?(.*)$/))) { flush(); block(inline(m[1]), { indent: 14, gray: 0.35, gap: 3 }); continue; }
    if ((m = line.match(/^\*\*(.+)\*\*$/))) { flush(); block(m[1], { font: 'F2' }); continue; }
    para.push(line.trim());
  }
  flush(); newPage();
  if (!pages.length) pages.push([]);

  // Footer with page numbers
  pages.forEach((p, i) => p.push(`BT 0.55 g /F1 8.5 Tf ${MARGIN} 28 Td (${encode(`${title}${author ? ' · ' + author : ''}`)}) Tj ET`, `BT 0.55 g /F1 8.5 Tf ${PAGE_W - MARGIN - 40} 28 Td (${i + 1} / ${pages.length}) Tj ET`));

  // Assemble objects
  const objs = [];
  const add = (s) => { objs.push(s); return objs.length; };
  const catalog = add(null), pagesObj = add(null);
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const f3 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>');
  const kids = [];
  for (const p of pages) {
    const stream = p.join('\n');
    const c = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R /F3 ${f3} 0 R >> >> /Contents ${c} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  const info = add(`<< /Title (${encode(title)}) /Producer (Loft)${author ? ` /Author (${encode(author)})` : ''} >>`);

  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return { buffer: Buffer.from(out, 'latin1'), pages: pages.length };
}
