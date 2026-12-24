// Markdown renderer for Loft: safe (all HTML is escaped; only a short list of harmless tags is allowed back) and
// close to "everything": headings 1-6, nested lists, task lists, tables, quotes and callouts, code with highlighting
// and a copy button, ```svg drawings, footnotes, definition lists, collapsible <details>, highlights, sub/superscript, emoji.
(function () {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const EMOJI = { smile: '😄', grin: '😁', joy: '😂', laughing: '😆', wink: '😉', blush: '😊', heart_eyes: '😍', thinking: '🤔', sunglasses: '😎', cry: '😢', sob: '😭', scream: '😱', angry: '😠', thumbsup: '👍', '+1': '👍', thumbsdown: '👎', '-1': '👎', clap: '👏', pray: '🙏', wave: '👋', muscle: '💪', eyes: '👀', fire: '🔥', rocket: '🚀', tada: '🎉', sparkles: '✨', star: '⭐', zap: '⚡', bulb: '💡', heart: '❤️', broken_heart: '💔', white_check_mark: '✅', check: '✔️', x: '❌', warning: '⚠️', question: '❓', exclamation: '❗', bug: '🐛', memo: '📝', book: '📖', calendar: '📅', pushpin: '📌', link: '🔗', lock: '🔒', key: '🔑', gear: '⚙️', hammer: '🔨', wrench: '🔧', package: '📦', chart_with_upwards_trend: '📈', mag: '🔍', bell: '🔔', trophy: '🏆',100: '💯', checkered_flag: '🏁', construction: '🚧', hourglass: '⏳', coffee: '☕', pizza: '🍕', party: '🥳', robot: '🤖', brain: '🧠', seedling: '🌱', globe: '🌍', moneybag: '💰', handshake: '🤝', ok_hand: '👌', point_right: '👉', arrow_right: '➡️', arrow_up: '⬆️', arrow_down: '⬇️', red_circle: '🔴', green_circle: '🟢', yellow_circle: '🟡', blue_circle: '🔵' };

  // ---------------------------------------------------------------- inline
  const SAFE_TAGS = 'kbd|mark|sub|sup|b|i|u|s|em|strong|ins|del|small';
  const okUrl = (u) => /^(https?:\/\/|mailto:)/i.test(u);
  const okImg = (u) => /^(\/(?!\/)|data:image\/(png|jpe?g|gif|webp|svg\+xml)[;,])/i.test(u);

  function inline(s, ctx) {
    const slots = ctx.slots;
    const hold = (html) => { slots.push(html); return `\u0001${slots.length - 1}\u0001`; };
    s = s.replace(/\\([\\`*_{}\[\]()#+\-.!|~>^=:<@])/g, (_, c) => hold(esc(c)));
    s = s.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_, __, c) => hold(`<code>${esc(c.replace(/^ (.*) $/, '$1'))}</code>`));
    s = s.replace(/!\[([^\]\n]*)\]\(\s*([^\s)]+)(?:\s+"([^"]*)")?\s*\)/g, (all, alt, url, title) => {
      if (okImg(url)) return hold(`<a class="md-img-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer"><img class="md-img" src="${esc(url)}" alt="${esc(alt)}"${title ? ` title="${esc(title)}"` : ''} loading="lazy"></a>`);
      // Remote pictures are not loaded (they could leak what is on screen to another server): show a link instead.
      return okUrl(url) ? hold(`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">🖼 ${esc(alt || url)}</a>`) : esc(all);
    });
    s = s.replace(/\[([^\]\n]+)\]\(\s*([^\s)]+)(?:\s+"([^"]*)")?\s*\)/g, (all, t, url, title) =>
      okUrl(url) ? hold(`<a href="${esc(url)}"${title ? ` title="${esc(title)}"` : ''} target="_blank" rel="noopener noreferrer">${inline(t, ctx)}</a>`) : all);
    s = s.replace(/<((?:https?:\/\/|mailto:)[^\s>]+)>/gi, (_, u) => hold(`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(u)}</a>`));
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<]+[^\s<.,;:!?)'"])/g, (_, pre, u) => pre + hold(`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(u)}</a>`));
    s = s.replace(/\[\^([^\]\s]+)\]/g, (all, id) => {
      if (!(id in ctx.fnDefs)) return all;
      let n = ctx.fnOrder.indexOf(id) + 1;
      if (!n) { ctx.fnOrder.push(id); n = ctx.fnOrder.length; }
      return hold(`<sup class="fnref">[${n}]</sup>`);
    });
    s = esc(s);
    s = s.replace(new RegExp(`&lt;(/?)(${SAFE_TAGS})&gt;`, 'gi'), (_, sl, t) => `<${sl}${t.toLowerCase()}>`).replace(/&lt;br\s*\/?&gt;/gi, '<br>');
    s = s.replace(/\*\*\*([^*\n]+?)\*\*\*/g, '<strong><em>$1</em></strong>');
    s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^\w])__(.+?)__(?!\w)/g, '$1<strong>$2</strong>');
    s = s.replace(/(^|[^\w*])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/~~(.+?)~~/g, '<del>$1</del>');
    s = s.replace(/==([^=\n]+)==/g, '<mark>$1</mark>');
    s = s.replace(/\^([^\s^]+)\^/g, '<sup>$1</sup>');
    s = s.replace(/(^|[^~])~([^\s~]+)~(?!~)/g, '$1<sub>$2</sub>');
    s = s.replace(/:([a-z0-9_+-]+):/g, (all, n) => EMOJI[n] || all);
    // Only real people (or agents) and real topics get highlighted; anything else stays plain text.
    s = s.replace(/(^|[^\w&])@([\p{L}\p{N}._-]+)/gu, (all, pre, raw) => {
      const name = raw.replace(/[._-]+$/, ''), tail = raw.slice(name.length);
      return name && window.loftIsMention && window.loftIsMention(name) ? `${pre}<span class="mention" data-mention="${name}">@${name}</span>${tail}` : all;
    });
    s = s.replace(/(^|[\s(])#([a-z0-9_-]{2,40}(?:\/[a-z0-9_-]{2,40})?)(?![\w/-])/g, (all, pre, slug) => {
      const href = window.loftTopicHref && window.loftTopicHref(slug);
      return href ? `${pre}<a class="topic-ref" href="${href}">#${slug}</a>` : all;
    });
    return s;
  }

  // ---------------------------------------------------------------- code
  const C_LIKE = /^(js|javascript|jsx|ts|typescript|tsx|java|c|cpp|c\+\+|cs|csharp|go|rust|rs|swift|kotlin|kt|php|scala|dart|css|scss|less|json|jsonc|json5)$/;
  const HASH = /^(py|python|sh|bash|zsh|shell|yaml|yml|ruby|rb|toml|ini|dockerfile|r|perl|makefile|env)$/;
  const KW = new Set(('as async await break case catch class const continue def default del delete do elif else enum except export extends false finally fn for from func function if impl import in interface is lambda let loop match mod new nil none None null not of or package pass pub raise return self static struct super switch then this throw true True False try type typeof use var void while with yield and select where join insert update create table values set order by group limit into on primary key foreign references unique public private protected abstract final override readonly').split(' '));

  function highlight(code, lang) {
    const l = (lang || '').toLowerCase();
    if (l === 'diff' || l === 'patch') return code.split('\n').map((ln) => `<span class="${/^\+/.test(ln) ? 'tk-add' : /^-/.test(ln) ? 'tk-del' : /^@@/.test(ln) ? 'tk-k' : ''}">${esc(ln)}</span>`).join('\n');
    const html = /^(html|xml|svg|vue|xhtml)$/.test(l), sql = l === 'sql', slash = C_LIKE.test(l), hash = HASH.test(l);
    if (!html && !sql && !slash && !hash) return esc(code);
    const NEVER = '((?!)[^])';
    const comment = html ? '(<!--[\\s\\S]*?-->)' : slash ? '(\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/)' : hash ? '(#[^\\n]*)' : '(--[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/)';
    const string = html ? NEVER : '("(?:\\\\.|[^"\\\\\\n])*"|\'(?:\\\\.|[^\'\\\\\\n])*\'' + (slash || hash ? '|`(?:\\\\.|[^`\\\\])*`' : '') + ')';
    const tag = html ? '(<\\/?[A-Za-z][^>]*>)' : NEVER;
    const re = new RegExp([comment, string, '(\\b\\d+(?:\\.\\d+)?\\b)', '([A-Za-z_][\\w]*)', tag].join('|'), 'g');
    let out = '', last = 0, m;
    while ((m = re.exec(code))) {
      out += esc(code.slice(last, m.index));
      last = m.index + m[0].length;
      const t = m[0];
      if (m[1] !== undefined) out += `<span class="tk-c">${esc(t)}</span>`;
      else if (m[2]) out += `<span class="tk-s">${esc(t)}</span>`;
      else if (m[3]) out += `<span class="tk-n">${esc(t)}</span>`;
      else if (m[4]) out += !html && KW.has(sql ? t.toLowerCase() : t) ? `<span class="tk-k">${esc(t)}</span>` : esc(t);
      else out += `<span class="tk-k">${esc(t)}</span>`;
    }
    return out + esc(code.slice(last));
  }

  function codeBlock(code, lang) {
    const l = (lang || '').toLowerCase();
    if (l === 'svg' && /<svg[\s>]/i.test(code)) {
      // A drawing: shown as a picture (an <img> can never run scripts), source one tap away.
      const src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(code.trim());
      return `<div class="md-drawing"><img src="${src}" alt="Drawing"><button type="button" class="md-src-btn" title="Show the SVG code" aria-label="Show the SVG code">&lt;/&gt;</button><pre hidden><code>${highlight(code, 'xml')}</code></pre></div>`;
    }
    return `<div class="codeblock"><div class="cb-head"><span>${esc(lang || 'code')}</span><button type="button" class="cb-copy">Copy</button></div><pre><code>${highlight(code, lang)}</code></pre></div>`;
  }

  // ---------------------------------------------------------------- blocks
  const LIST = /^( *)([-*+]|\d{1,9}[.)])\s+(.*)$/;
  const HR = /^ {0,3}([-*_])( *\1){2,} *$/;
  const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
  const ROW = /\|/;
  const DELIM = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
  const indentOf = (l) => l.match(/^ */)[0].length;
  const cellsOf = (r) => r.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
  const CALLOUTS = { note: ['ℹ️', 'Note'], info: ['ℹ️', 'Info'], tip: ['💡', 'Tip'], important: ['❗', 'Important'], warning: ['⚠️', 'Warning'], caution: ['🛑', 'Caution'], danger: ['🛑', 'Danger'], success: ['✅', 'Success'], question: ['❓', 'Question'] };

  function blocks(src, ctx, tight) {
    const lines = src.split('\n');
    let html = '', para = [], i = 0;
    const flushPara = () => {
      if (!para.length) return;
      const text = para.map((l) => inline(l.replace(/\s+$/, ''), ctx)).join('<br>');
      html += tight ? text : `<p>${text}</p>`;
      para = [];
    };

    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { flushPara(); i++; continue; }
      let m;

      if ((m = line.match(FENCE))) {
        flushPara();
        const fence = m[1], lang = m[2], body = [];
        const close = new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}\\s*$`);
        for (i++; i < lines.length && !close.test(lines[i]); i++) body.push(lines[i]);
        i++;
        html += codeBlock(body.join('\n'), lang);
        continue;
      }

      if (/^\s*<details(\s+open)?\s*>/i.test(line)) {
        flushPara();
        let depth = 0, chunk = [];
        for (; i < lines.length; i++) {
          chunk.push(lines[i]);
          depth += (lines[i].match(/<details[\s>]/gi) || []).length - (lines[i].match(/<\/details>/gi) || []).length;
          if (depth <= 0) { i++; break; }
        }
        let inner = chunk.join('\n');
        const open = /^\s*<details\s+open/i.test(inner);
        inner = inner.replace(/^\s*<details[^>]*>/i, '').replace(/<\/details>\s*$/i, '');
        let summary = 'Details';
        const sm = inner.match(/^\s*<summary>([\s\S]*?)<\/summary>/i);
        if (sm) { summary = sm[1].trim(); inner = inner.slice(sm[0].length); }
        html += `<details class="md-details"${open ? ' open' : ''}><summary>${inline(summary, ctx)}</summary><div class="md-details-body">${blocks(inner.trim(), ctx)}</div></details>`;
        continue;
      }

      if ((m = line.match(/^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/))) { flushPara(); html += `<h${m[1].length}>${inline(m[2], ctx)}</h${m[1].length}>`; i++; continue; }

      if (para.length && /^ {0,3}=+\s*$/.test(line)) { html += `<h1>${para.map((l) => inline(l, ctx)).join(' ')}</h1>`; para = []; i++; continue; }
      if (para.length && /^ {0,3}-{2,}\s*$/.test(line)) { html += `<h2>${para.map((l) => inline(l, ctx)).join(' ')}</h2>`; para = []; i++; continue; }

      if (HR.test(line)) { flushPara(); html += '<hr>'; i++; continue; }

      if (/^ {0,3}>/.test(line)) {
        flushPara();
        const q = [];
        for (; i < lines.length && /^ {0,3}>/.test(lines[i]); i++) q.push(lines[i].replace(/^ {0,3}> ?/, ''));
        const co = q[0].match(/^\[!(\w+)\]\s*(.*)$/);
        ctx.nq++;
        if (co && CALLOUTS[co[1].toLowerCase()]) {
          const [icon, label] = CALLOUTS[co[1].toLowerCase()];
          html += `<div class="callout callout-${co[1].toLowerCase()}"><div class="callout-title">${icon} ${co[2] ? inline(co[2], ctx) : label}</div>${blocks(q.slice(1).join('\n'), ctx)}</div>`;
        } else html += `<blockquote>${blocks(q.join('\n'), ctx)}</blockquote>`;
        ctx.nq--;
        continue;
      }

      if (ROW.test(line) && i + 1 < lines.length && DELIM.test(lines[i + 1]) && /-/.test(lines[i + 1]) && (ROW.test(lines[i + 1]) || ROW.test(line))) {
        flushPara();
        const head = cellsOf(line), align = cellsOf(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : ''));
        const td = (tag, c, n) => `<${tag}${align[n] ? ` style="text-align:${align[n]}"` : ''}>${inline(c, ctx)}</${tag}>`;
        let t = `<div class="md-table"><table><thead><tr>${head.map((c, n) => td('th', c, n)).join('')}</tr></thead><tbody>`;
        for (i += 2; i < lines.length && lines[i].trim() && ROW.test(lines[i]); i++) { const cs = cellsOf(lines[i]); t += `<tr>${head.map((_, n) => td('td', cs[n] || '', n)).join('')}</tr>`; }
        html += t + '</tbody></table></div>';
        continue;
      }

      if ((m = line.match(LIST)) && (!para.length || /^ *[-*+]/.test(line) || /^ *1[.)]/.test(line))) {
        flushPara();
        const r = parseList(lines, i, ctx);
        html += r.html; i = r.next;
        continue;
      }

      // definition list: "Term" followed by ": definition"
      if (!para.length && i + 1 < lines.length && /^:\s+\S/.test(lines[i + 1]) ) {
        let dl = '<dl>';
        while (i < lines.length && lines[i].trim() && !/^:\s/.test(lines[i]) && i + 1 < lines.length && /^:\s+\S/.test(lines[i + 1])) {
          dl += `<dt>${inline(lines[i], ctx)}</dt>`; i++;
          while (i < lines.length && /^:\s+\S/.test(lines[i])) { dl += `<dd>${inline(lines[i].replace(/^:\s+/, ''), ctx)}</dd>`; i++; }
        }
        html += dl + '</dl>';
        continue;
      }

      para.push(line);
      i++;
    }
    flushPara();
    return html;
  }

  function parseList(lines, i, ctx) {
    const first = lines[i].match(LIST), base = first[1].length, ordered = /\d/.test(first[2][0]);
    const start = ordered ? parseInt(first[2], 10) : 1;
    const items = [];
    let loose = false;
    while (i < lines.length) {
      const m = lines[i].match(LIST);
      if (!m || m[1].length >= base + 2 || /\d/.test(m[2][0]) !== ordered || HR.test(lines[i])) break;
      const marker = m[2], contentIndent = m[1].length + marker.length + 1;
      const body = [m[3]];
      let j = i + 1;
      while (j < lines.length) {
        const l = lines[j];
        if (!l.trim()) {
          let k = j + 1; while (k < lines.length && !lines[k].trim()) k++;
          if (k < lines.length && indentOf(lines[k]) >= contentIndent) { for (; j < k; j++) body.push(''); loose = true; continue; }
          // a blank line before the next item of this list makes the list loose
          if (k < lines.length) { const nm = lines[k].match(LIST); if (nm && nm[1].length < base + 2 && /\d/.test(nm[2][0]) === ordered) loose = true; }
          break;
        }
        if (indentOf(l) >= contentIndent) { body.push(l.slice(contentIndent)); j++; continue; }
        if (LIST.test(l) || FENCE.test(l) || /^ {0,3}(#{1,6}\s|>)/.test(l) || HR.test(l)) break;
        body.push(l.trim()); j++; // lazy continuation of the paragraph
      }
      items.push({ marker, body: body.join('\n').replace(/\n+$/, '') });
      i = j;
      if (i < lines.length && !lines[i].trim()) { let k = i; while (k < lines.length && !lines[k].trim()) k++; if (k < lines.length && LIST.test(lines[k]) && lines[k].match(LIST)[1].length < base + 2) i = k; else break; }
    }
    const tag = ordered ? 'ol' : 'ul';
    let html = `<${tag}${ordered && start !== 1 ? ` start="${start}"` : ''}>`;
    for (const it of items) {
      let text = it.body, cls = '', box = '';
      const tm = text.match(/^\[([ xX])\]\s+([\s\S]*)$/);
      if (tm && /^[-*]$/.test(it.marker)) {
        const done = tm[1] !== ' ', live = ctx.tasks && !ctx.nq;
        box = `<input type="checkbox" ${done ? 'checked' : ''} ${live ? `data-task="${ctx.taskIdx++}"` : 'disabled'}> `;
        cls = ` class="task${done ? ' done' : ''}"`;
        text = tm[2];
      }
      const inner = blocks(text, ctx, !loose);
      html += `<li${cls}>${box}${box ? `<span>${inner}</span>` : inner}</li>`;
    }
    return { html: html + `</${tag}>`, next: i };
  }

  window.renderMarkdown = function (src, { tasks = false } = {}) {
    const ctx = { slots: [], tasks, taskIdx: 0, nq: 0, fnDefs: {}, fnOrder: [] };
    // footnote definitions: "[^1]: text" (outside code fences)
    let fence = null;
    const body = String(src || '').replace(/\r/g, '').split('\n').filter((l) => {
      const f = l.match(/^ {0,3}(`{3,}|~{3,})/);
      if (f) { if (!fence) fence = f[1][0]; else if (fence === f[1][0]) fence = null; }
      if (fence) return true;
      const d = l.match(/^\[\^([^\]\s]+)\]:\s+(.*)$/);
      if (d) { ctx.fnDefs[d[1]] = d[2]; return false; }
      return true;
    }).join('\n');
    let html = blocks(body, ctx);
    if (ctx.fnOrder.length) html += `<section class="footnotes"><hr><ol>${ctx.fnOrder.map((id) => `<li>${inline(ctx.fnDefs[id], ctx)}</li>`).join('')}</ol></section>`;
    for (let n = 0; n < 4; n++) html = html.replace(/\u0001(\d+)\u0001/g, (_, k) => ctx.slots[k]);
    return html;
  };

  // Toggle the nth "- [ ]" task line in markdown source (task lines inside code fences do not count).
  window.toggleTask = function (src, idx) {
    let n = -1, fence = null;
    return src.split('\n').map((line) => {
      const f = line.match(/^ {0,3}(`{3,}|~{3,})/);
      if (f) { if (!fence) fence = f[1][0]; else if (fence === f[1][0]) fence = null; return line; }
      if (fence) return line;
      const m = line.match(/^(\s*[-*]\s+\[)([ xX])(\]\s+.*)$/);
      if (!m) return line;
      n++;
      return n === idx ? m[1] + (m[2] === ' ' ? 'x' : ' ') + m[3] : line;
    }).join('\n');
  };

  // Corner button on drawings: show / hide the SVG code.
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('.md-src-btn');
    if (!b) return;
    const pre = b.parentNode.querySelector('pre'); pre.hidden = !pre.hidden;
    b.classList.toggle('on', !pre.hidden);
  });

  // Copy button on code blocks.
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('.cb-copy');
    if (!b) return;
    const text = b.closest('.codeblock').querySelector('code').textContent;
    const done = () => { b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 1400); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, () => {});
    else { const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); try { document.execCommand('copy'); done(); } catch (_) {} t.remove(); }
  });

  window.escapeHtml = esc;
})();
