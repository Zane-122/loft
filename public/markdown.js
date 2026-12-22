// Small, safe Markdown renderer: escapes all HTML first, then adds a limited set of formatting.
(function () {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function inline(s, slots) {
    const hold = (html) => { slots.push(html); return `\u0001${slots.length - 1}\u0001`; };
    s = s.replace(/`([^`\n]+)`/g, (_, c) => hold(`<code>${c}</code>`));
    s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t, u) => hold(`<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`));
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<]+[^\s<.,;:!?)'"])/g, (_, pre, u) => pre + hold(`<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`));
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^\w*])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
    // Only real people (or agents) and real topics get highlighted; anything else stays plain text.
    s = s.replace(/(^|[^\w&])@([\p{L}\p{N}._-]+)/gu, (all, pre, raw) => {
      const name = raw.replace(/[._-]+$/, ''), tail = raw.slice(name.length);
      return name && window.loftIsMention && window.loftIsMention(name) ? `${pre}<span class="mention" data-mention="${name}">@${name}</span>${tail}` : all;
    });
    s = s.replace(/(^|[\s(])#([a-z0-9_-]{2,40})\b/g, (all, pre, slug) => {
      const href = window.loftTopicHref && window.loftTopicHref(slug);
      return href ? `${pre}<a class="topic-ref" href="${href}">#${slug}</a>` : all;
    });
    return s;
  }

  window.renderMarkdown = function (src, { tasks = false } = {}) {
    const slots = [];
    let text = esc(src || '');
    text = text.replace(/```[^\n]*\n?([\s\S]*?)```/g, (_, code) => { slots.push(`<pre><code>${code.replace(/\n$/, '')}</code></pre>`); return `\n\u0001${slots.length - 1}\u0001\n`; });
    // Tables: a header row, a |---|---| row, then body rows.
    {
      const L = text.split('\n'), out = [];
      const cells = (r) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const isRow = (r) => /^\s*\|.*\|\s*$/.test(r);
      for (let i = 0; i < L.length; i++) {
        if (isRow(L[i]) && i + 1 < L.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(L[i + 1]) && L[i + 1].includes('|')) {
          const head = cells(L[i]), align = cells(L[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : ''));
          const td = (tag, c, n) => `<${tag}${align[n] ? ` style="text-align:${align[n]}"` : ''}>${inline(c, slots)}</${tag}>`;
          let html = `<div class="md-table"><table><thead><tr>${head.map((c, n) => td('th', c, n)).join('')}</tr></thead><tbody>`;
          i += 2;
          for (; i < L.length && isRow(L[i]); i++) html += `<tr>${head.map((_, n) => td('td', cells(L[i])[n] || '', n)).join('')}</tr>`;
          i--;
          slots.push(html + '</tbody></table></div>');
          out.push(`\u0001${slots.length - 1}\u0001`);
        } else out.push(L[i]);
      }
      text = out.join('\n');
    }
    const lines = text.split('\n');
    let html = '', list = null, para = [], quote = [], taskIdx = 0;
    const flushPara = () => { if (para.length) { html += `<p>${para.map((l) => inline(l, slots)).join('<br>')}</p>`; para = []; } };
    const flushQuote = () => { if (quote.length) { html += `<blockquote>${quote.map((l) => inline(l, slots)).join('<br>')}</blockquote>`; quote = []; } };
    const closeList = () => { if (list) { html += `</${list}>`; list = null; } };
    const openList = (kind) => { if (list !== kind) { closeList(); html += `<${kind}>`; list = kind; } };
    const flushAll = () => { flushPara(); flushQuote(); closeList(); };
    for (const line of lines) {
      let m;
      if (/^\u0001\d+\u0001$/.test(line.trim())) { flushAll(); html += line.trim(); continue; }
      if (!line.trim()) { flushAll(); continue; }
      if ((m = line.match(/^(#{1,3})\s+(.*)$/))) { flushAll(); const n = m[1].length; html += `<h${n}>${inline(m[2], slots)}</h${n}>`; continue; }
      if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { flushAll(); html += '<hr>'; continue; }
      if ((m = line.match(/^&gt;\s?(.*)$/))) { flushPara(); closeList(); quote.push(m[1]); continue; }
      flushQuote();
      if ((m = line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.*)$/))) {
        flushPara(); openList('ul');
        const done = m[1] !== ' ';
        html += `<li class="task${done ? ' done' : ''}"><input type="checkbox" ${done ? 'checked' : ''} ${tasks ? `data-task="${taskIdx}"` : 'disabled'}> <span>${inline(m[2], slots)}</span></li>`;
        taskIdx++; continue;
      }
      if ((m = line.match(/^\s*[-*]\s+(.*)$/))) { flushPara(); openList('ul'); html += `<li>${inline(m[1], slots)}</li>`; continue; }
      if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) { flushPara(); openList('ol'); html += `<li>${inline(m[1], slots)}</li>`; continue; }
      closeList(); para.push(line);
    }
    flushAll();
    for (let i = 0; i < 3; i++) html = html.replace(/\u0001(\d+)\u0001/g, (_, n) => slots[n]);
    return html;
  };

  // Toggle the nth "- [ ]" task line in markdown source.
  window.toggleTask = function (src, idx) {
    let n = -1;
    return src.split('\n').map((line) => {
      const m = line.match(/^(\s*[-*]\s+\[)([ xX])(\]\s+.*)$/);
      if (!m) return line;
      n++;
      return n === idx ? m[1] + (m[2] === ' ' ? 'x' : ' ') + m[3] : line;
    }).join('\n');
  };
  window.escapeHtml = esc;
})();
