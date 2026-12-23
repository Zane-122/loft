// Loft MCP tools, served by the Loft server itself (POST /mcp) so every client gets new tools
// on deploy. The stdio file people download (mcp/loft-mcp.js) only forwards to this.
export const VERSION = '2.0.0';
export const INSTRUCTIONS = 'Loft is the team\'s chat + shared notes + ideas board + calendar. Topics are channels; messages can have thread replies; notes are shared Markdown docs; ideas move through new → exploring → doing → done/parked; messages can carry PDF attachments (read them with read_pdf, send with attach_pdf); the calendar holds team events (call list_events first to get today\'s date and the user\'s timezone); post_message can also schedule a message (send_at) or start a poll (poll_options), and remind_me sets a private reminder on a message. The decision log (list_decisions) is what the team has settled: check it before suggesting a direction, and do not re-open or contradict a current decision without saying so. Only people add to it. Read before you write. Cite messages as [msg id]. The idea map is a read-only graph of how the team\'s ideas connect; only the AI changes it, through update_idea_map, and only when the user asks to update/refresh it (see the update_idea_map prompt). You can react to messages with react_to_message, and delete the user\'s own messages (and your own replies) with delete_message, only when asked. Only post messages or PDFs, edit notes, change ideas or calendar events when the user asks; prefer update_note mode "append" over "replace". Write messages in Markdown and make them as rich as the request deserves. Everything renders: headings # to ######, **bold**, *italic*, ***both***, ~~strike~~, ==highlight==, H~2~O and x^2^, `inline code`, nested bullet / numbered / - [ ] task lists, > quotes, callouts (> [!NOTE], [!TIP], [!WARNING], [!IMPORTANT], [!SUCCESS], [!QUESTION], [!CAUTION] with an optional title after it), | tables | with alignment, fenced code blocks with a language (highlighted, with a copy button), diffs (```diff), footnotes ([^1] and [^1]: text), definition lists (Term then : definition), collapsible <details><summary>Title</summary> … </details> (blank lines inside, Markdown works inside), <kbd>, [links](https://…), :emoji: shortcodes, horizontal rules, and drawings: a ```svg block containing a full <svg> shows as a picture (use it for diagrams, charts, logos). Pictures from the web are shown as links, not loaded; only uploaded files and data: images appear inline. Do not use raw HTML other than the tags listed. Mention people as @name and topics as #topic. Match the length to the request: a quick answer stays short, a report or plan can be structured.';

const STATUSES = ['new', 'exploring', 'doing', 'done', 'parked'];
const DOWS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const validTz = (tz) => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } };

// api(method, path, body) calls the Loft REST API as the signed-in user. tz is an IANA zone like "America/New_York".
export function createMcp({ api, tz, base }) {
  const TZ = tz && validTz(tz) ? tz : 'UTC';
  const BASE = base;
  const dtf = new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' });
  function parts(ms) {
    const p = Object.fromEntries(dtf.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return { y: p.year, m: p.month, d: p.day, h: p.hour, mi: p.minute, wd: p.weekday, date: `${p.year}-${p.month}-${p.day}` };
  }
  const offsetMin = (ms) => { const p = parts(ms); return (Date.UTC(+p.y, +p.m - 1, +p.d, +p.h, +p.mi) - Math.floor(ms / 60000) * 60000) / 60000; };
  function wallToUtc(y, mo, d, h, mi) {
    const guess = Date.UTC(y, mo - 1, d, h, mi);
    let t = guess - offsetMin(guess) * 60000;
    const o2 = offsetMin(t); t = guess - o2 * 60000;
    return t;
  }
  const offsetStr = (ms) => { const o = offsetMin(ms); const a = Math.abs(o); return `UTC${o >= 0 ? '+' : '-'}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`; };
  const fmtDay = (ms) => { const p = parts(ms); return `${p.wd} ${p.date}`; };
  const fmtDate = (s) => `${DOWS[new Date(s + 'T12:00:00Z').getUTCDay()]} ${s}`;
  const nowLine = () => { const n = Date.now(); const p = parts(n); return `Now: ${p.wd} ${p.date} ${p.h}:${p.mi} (${TZ}, ${offsetStr(n)})`; };
  const qs = (o) => {
    const p = Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}=${encodeURIComponent(v)}`);
    return p.length ? `?${p.join('&')}` : '';
  };

  // ------------------------------------------------------------------ formatting (LLM-friendly plain text)
  const pad = (n) => String(n).padStart(2, '0');
  const fmtTime = (ts) => { const p = parts(ts); return `${p.y}-${p.m}-${p.d} ${p.h}:${p.mi}`; };
  const kb = (n) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);
  function fmtMsg(m, indent = '') {
    const flags = [m.via_ai ? 'via AI' : '', m.pinned ? 'pinned' : '', m.edited_at ? 'edited' : '', m.decision ? (m.decision.replaced_by ? `decided, later replaced by msg ${m.decision.replaced_by}` : 'DECIDED') : ''].filter(Boolean);
    const head = `${indent}[msg ${m.id}] ${fmtTime(m.created_at)} ${m.user.name}${flags.length ? ` (${flags.join(', ')})` : ''}:`;
    const bodyIndent = indent.replace('↳', ' ');
    const body = m.body.split('\n').map((l) => `${bodyIndent}  ${l}`).join('\n');
    const extra = [];
    if (m.reactions && m.reactions.length) extra.push(`reactions: ${m.reactions.map((r) => `${r.emoji}×${r.users.length} (${r.users.join(', ')})`).join(' ')}`);
    for (const f of m.attachments || []) extra.push(`📎 [file ${f.id}] ${f.filename} (${f.pages ? `${f.pages} p, ` : ''}${kb(f.size)}) ${BASE}${f.url}`);
    if (m.poll) extra.push(`poll${m.poll.closed ? ' (ended)' : ''}: ${m.poll.options.map((o) => `${o.text} = ${o.votes.length}${o.votes.length ? ` (${o.votes.map((v) => v.name).join(', ')})` : ''}`).join(' | ')}`);
    if (!m.replies && m.reply_count) extra.push(`${m.reply_count} thread repl${m.reply_count === 1 ? 'y' : 'ies'} (read_thread ${m.id})`);
    let out = `${head}\n${body}${extra.length ? `\n${bodyIndent}  [${extra.join(' · ')}]` : ''}`;
    if (m.replies && m.replies.length) out += '\n' + m.replies.map((r) => fmtMsg(r, indent + '    ↳ ')).join('\n');
    return out;
  }
  const fmtNoteLine = (n) => `- [note ${n.id}] "${n.title}"${n.topic_name ? ` in #${n.topic_name}` : ''} · updated ${fmtTime(n.updated_at)}${n.updated_by ? ` by ${n.updated_by}` : ''}${n.via_ai ? ' (AI-edited)' : ''}${n.excerpt ? `\n    ${n.excerpt.slice(0, 140)}` : ''}`;
  const fmtIdea = (i) => `- [idea ${i.id}] (${i.status}) ${i.title}${i.topic_name ? ` · #${i.topic_name}` : ''} · ▲${i.voters.length}${i.voters.length ? ` (${i.voters.join(', ')})` : ''}${i.assignees && i.assignees.length ? ` · assigned to ${i.assignees.map((a) => a.name).join(', ')}` : ''} · by ${i.created_by || 'unknown'}${i.source_message_id ? ` · from msg ${i.source_message_id}` : ''}${i.body ? `\n    ${i.body.replace(/\n+/g, ' ').slice(0, 300)}` : ''}`;

  // ------------------------------------------------------------------ tools
  // Calendar times are shown in the user's timezone (sent by the client), with the offset,
  // so the AI can reason about "tomorrow 3pm".
  function fmtEvent(e) {
    let when;
    if (e.all_day) {
      when = e.start_date === e.end_date ? `${fmtDate(e.start_date)} all day` : `${fmtDate(e.start_date)} → ${fmtDate(e.end_date)} all day`;
    } else {
      const s = parts(Date.parse(e.start)); const en = parts(Date.parse(e.end));
      when = s.date === en.date ? `${s.wd} ${s.date} ${s.h}:${s.mi}–${en.h}:${en.mi}` : `${s.wd} ${s.date} ${s.h}:${s.mi} → ${en.wd} ${en.date} ${en.h}:${en.mi}`;
    }
    const bits = [e.topic_name ? `#${e.topic_name}` : '', e.location, e.attendees.length ? `with ${e.attendees.map((a) => a.name).join(', ')}` : '', e.via_ai ? 'AI-edited' : ''].filter(Boolean);
    return `- [event ${e.id}] ${when} "${e.title}"${bits.length ? ' · ' + bits.join(' · ') : ''}${e.description ? `\n    ${e.description.replace(/\n+/g, ' ').slice(0, 300)}` : ''}`;
  }
  // "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM" without an offset is read in the user's timezone.
  function toIso(v, allDay) {
    if (v == null || v === '') return undefined;
    const s = String(v).trim();
    let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return allDay ? s : new Date(wallToUtc(+m[1], +m[2], +m[3], 0, 0)).toISOString();
    m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?$/);
    if (m) return new Date(wallToUtc(+m[1], +m[2], +m[3], +m[4], +m[5])).toISOString();
    return s; // already has Z or an offset
  }
  const WHEN_DESC = 'Local date/time like "2026-03-04T15:00" (read in the user\'s timezone, see list_events "Now:"), or with an explicit offset like "2026-03-04T15:00:00-08:00". For all-day events use a date "2026-03-04".';
  const eventFields = {
    title: { type: 'string' },
    start: { type: 'string', description: WHEN_DESC },
    end: { type: 'string', description: 'Same format as start. Optional: defaults to 1 hour after start (or the same day for all-day). For all-day events the end date is inclusive.' },
    all_day: { type: 'boolean' },
    location: { type: 'string', description: 'Room, address or video link' },
    description: { type: 'string', description: 'Agenda, prep notes, links' },
    topic: { type: 'string', description: 'Topic the event belongs to (optional)' },
    attendees: { type: 'array', items: { type: 'string' }, description: 'Teammate names. Replaces the whole list on update.' },
  };
  const eventBody = (a) => ({
    title: a.title, all_day: a.all_day, location: a.location, description: a.description, attendees: a.attendees,
    start: toIso(a.start, a.all_day), end: toIso(a.end, a.all_day),
    ...(a.topic !== undefined ? { topic: a.topic ? String(a.topic).replace(/^#/, '') : null } : {}),
  });

  const topicArg = { type: 'string', description: 'Topic name (e.g. "product" or "#product") or numeric id' };
  const RO = { readOnlyHint: true, openWorldHint: false };
  const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

  const tools = [
    {
      name: 'list_topics',
      description: 'Overview of the Loft workspace: every topic (channel) with its description, message/note/open-idea counts and last activity, plus the team members. Start here.',
      inputSchema: { type: 'object', properties: { include_archived: { type: 'boolean', description: 'Also list archived topics' } } },
      annotations: RO,
      async run({ include_archived }) {
        const [{ topics }, { users, online }, { user }] = await Promise.all([api('GET', '/api/topics'), api('GET', '/api/users'), api('GET', '/api/me')]);
        const rows = topics.filter((t) => include_archived || !t.archived).map((t) =>
          `- #${t.name} (id ${t.id})${t.archived ? ' [archived]' : ''}: ${t.description || 'no description'} · ${t.message_count} messages · ${t.note_count} notes · ${t.open_ideas} open ideas · last activity ${t.last_activity ? fmtTime(t.last_activity) : 'never'}`);
        return `You are acting as ${user.name} in this Loft workspace (${BASE}).\n\nTopics:\n${rows.join('\n') || '(none)'}\n\nTeam: ${users.map((u) => u.name + (online.includes(u.id) ? ' (online)' : '') + (u.status ? ` [status: ${`${u.status.emoji} ${u.status.text}`.trim()}${u.status.until ? ` until ${fmtTime(u.status.until)}` : ''}${u.status.quiet ? ', notifications paused' : ''}]` : '')).join(', ')}`;
      },
    },
    {
      name: 'read_topic',
      description: 'Read the chat in a topic, oldest to newest, with thread replies inlined. Use this to summarize a conversation, find decisions, or get context before posting.',
      inputSchema: {
        type: 'object', required: ['topic'],
        properties: {
          topic: topicArg,
          hours: { type: 'number', description: 'Only messages (or threads with replies) from the last N hours. Omit for the most recent messages.' },
          limit: { type: 'number', description: 'Max top-level messages (default 100, max 500)' },
          include_replies: { type: 'boolean', description: 'Inline thread replies (default true)' },
        },
      },
      annotations: RO,
      async run({ topic, hours, limit, include_replies = true }) {
        const since = hours ? Date.now() - hours * 3600_000 : undefined;
        const r = await api('GET', `/api/topics/${encodeURIComponent(String(topic).replace(/^#/, ''))}/messages${qs({ limit: limit || 100, since, include_replies: include_replies ? 1 : undefined })}`);
        const head = `#${r.topic.name}: ${r.topic.description || 'no description'}\n${r.messages.length} top-level message(s)${hours ? ` active in the last ${hours}h` : ''}${r.has_more ? ' (older messages exist; raise limit to see more)' : ''}.`;
        return `${head}\n\n${r.messages.map((m) => fmtMsg(m)).join('\n\n') || '(no messages)'}`;
      },
    },
    {
      name: 'read_thread',
      description: 'Read one thread: the root message and all its replies.',
      inputSchema: { type: 'object', required: ['message_id'], properties: { message_id: { type: 'number', description: 'Id of the root message or any reply in the thread' } } },
      annotations: RO,
      async run({ message_id }) {
        const r = await api('GET', `/api/messages/${message_id}/thread`);
        return `Thread in #${r.root.topic_name}:\n\n${fmtMsg({ ...r.root, replies: r.replies })}`;
      },
    },
    {
      name: 'get_activity',
      description: 'Everything that happened across the workspace (or one topic) in a time window: new messages and thread replies grouped by topic, notes edited, ideas added or moved. Ideal for "catch me up", daily digests and weekly summaries.',
      inputSchema: {
        type: 'object',
        properties: { hours: { type: 'number', description: 'Look back this many hours (default 24, max 2160)' }, topic: { ...topicArg, description: 'Limit to one topic (optional)' } },
      },
      annotations: RO,
      async run({ hours = 24, topic }) {
        const r = await api('GET', `/api/activity${qs({ hours, topic: topic && String(topic).replace(/^#/, '') })}`);
        const parts = [`Activity since ${fmtTime(r.since)} (last ${hours}h)${topic ? ` in #${String(topic).replace(/^#/, '')}` : ''}:`];
        if (!r.topics.length && !r.notes.length && !r.ideas.length) return parts[0] + '\n\nNothing new.';
        for (const g of r.topics) {
          parts.push(`\n## #${g.topic.name} (${g.messages.filter((m) => !m.before_window).length} new)`);
          const roots = g.messages.filter((m) => !m.parent_id).map((m) => ({ ...m, replies: g.messages.filter((r) => r.parent_id === m.id) }));
          for (const m of roots) parts.push((m.before_window ? '(older thread with new replies)\n' : '') + fmtMsg(m));
        }
        if (r.notes.length) parts.push(`\n## Notes edited\n${r.notes.map(fmtNoteLine).join('\n')}`);
        if (r.ideas.length) parts.push(`\n## Ideas added or changed\n${r.ideas.map(fmtIdea).join('\n')}`);
        return parts.join('\n');
      },
    },
    {
      name: 'search',
      description: 'Full-text search across messages, notes and ideas. The query can include filters: from:name, in:topic, has:file, has:image, has:link, has:poll (with or without other words).',
      inputSchema: { type: 'object', required: ['query'], properties: { query: { type: 'string' }, topic: { ...topicArg, description: 'Limit to one topic (optional)' }, limit: { type: 'number', description: 'Max results per kind (default 30)' } } },
      annotations: RO,
      async run({ query, topic, limit }) {
        const r = await api('GET', `/api/search${qs({ q: query, topic: topic && String(topic).replace(/^#/, ''), limit })}`);
        const out = [`Search results for "${query}":`];
        out.push(`\nMessages (${r.messages.length}):\n${r.messages.map((m) => `#${m.topic_name}${m.parent_id ? ` (thread ${m.parent_id})` : ''} ${fmtMsg(m)}`).join('\n') || '(none)'}`);
        out.push(`\nNotes (${r.notes.length}):\n${r.notes.map(fmtNoteLine).join('\n') || '(none)'}`);
        out.push(`\nIdeas (${r.ideas.length}):\n${r.ideas.map(fmtIdea).join('\n') || '(none)'}`);
        return out.join('\n');
      },
    },
    {
      name: 'post_message',
      description: 'Post a message to a topic, or reply in a thread. Posts appear as the user with a "via AI" label. Write the message in Markdown and use its full range when it helps (headings, nested and task lists, tables, callouts, highlighted code blocks, ```svg drawings, collapsible sections, footnotes). Only post when the user asked you to.',
      inputSchema: {
        type: 'object', required: ['topic', 'text'],
        properties: { topic: topicArg, text: { type: 'string', description: 'Message body, written in Markdown. For a poll, the question.' }, thread_id: { type: 'number', description: 'Reply in this thread (id of the root or any reply)' },
          send_at: { type: 'string', description: `Send it later instead of now. ${WHEN_DESC} The user can edit or cancel it on their Later page.` },
          poll_options: { type: 'array', items: { type: 'string' }, description: 'Makes the message a poll with these 2 to 10 choices. People vote in the app. Cannot be combined with send_at.' },
          poll_multi: { type: 'boolean', description: 'With poll_options: allow more than one answer' } },
      },
      annotations: WRITE,
      async run({ topic, text, thread_id, send_at, poll_options, poll_multi }) {
        const base = `/api/topics/${encodeURIComponent(String(topic).replace(/^#/, ''))}`;
        if (send_at && poll_options) throw new Error('A poll cannot be scheduled. Post it now, or schedule a normal message.');
        if (send_at) {
          const { scheduled } = await api('POST', `${base}/schedule`, { body: text, parent_id: thread_id, at: toIso(send_at) });
          return `Scheduled for ${fmtTime(scheduled.send_at)} (${TZ}) in #${scheduled.topic_name}. Not posted yet; the user can change or cancel it on their Later page.`;
        }
        const { message } = await api('POST', `${base}/messages`, { body: text, parent_id: thread_id, poll: poll_options ? { options: poll_options, multi: poll_multi === true } : undefined });
        return `Posted [msg ${message.id}] in #${message.topic_name}${message.parent_id ? ` (thread ${message.parent_id})` : ''}.`;
      },
    },
    {
      name: 'remind_me',
      description: 'Set a private reminder for the user about a message. Loft notifies only them at that time. Setting it again on the same message moves it.',
      inputSchema: { type: 'object', required: ['message_id', 'when'], properties: { message_id: { type: 'number', description: 'The [msg id]' }, when: { type: 'string', description: WHEN_DESC } } },
      annotations: WRITE,
      async run({ message_id, when }) {
        const { reminder } = await api('POST', '/api/reminders', { message_id, at: toIso(when) });
        return `Reminder set for ${fmtTime(reminder.remind_at)} (${TZ}) about [msg ${message_id}].`;
      },
    },
    {
      name: 'list_later',
      description: "The user's private Later page: reminders they set on messages and their messages waiting to be sent. Also shows the current time and timezone.",
      inputSchema: { type: 'object', properties: {} },
      annotations: RO,
      async run() {
        const r = await api('GET', '/api/later');
        return `${nowLine()}\n\nReminders:\n${r.reminders.map((x) => `- ${x.due ? 'DUE since' : 'at'} ${fmtTime(x.remind_at)}\n${fmtMsg(x.message, '  ')}`).join('\n') || '(none)'}\n\nWaiting to send:\n${r.scheduled.map((x) => `- ${fmtTime(x.send_at)} to #${x.topic_name}${x.parent_id ? ` (thread ${x.parent_id})` : ''}: ${x.body.slice(0, 300)}${x.error ? ` [could not send: ${x.error}]` : ''}`).join('\n') || '(none)'}`;
      },
    },
    {
      name: 'attach_pdf',
      description: 'Post a PDF to a topic or thread, with an optional message. Give exactly one source: "markdown" (Loft turns your Markdown into a clean PDF; best for summaries, reports, meeting notes), "file_path" (a PDF on the user\'s computer; only works when connected through the local loft-mcp.js bridge), "content_base64" (the PDF\'s bytes), or "upload_file_id" (from get_upload_link). Only post when the user asked you to.',
      inputSchema: {
        type: 'object', required: ['topic'],
        properties: {
          topic: topicArg,
          text: { type: 'string', description: 'Message to go with the PDF (Markdown, optional)' },
          thread_id: { type: 'number', description: 'Reply in this thread (id of the root or any reply)' },
          filename: { type: 'string', description: 'File name shown in Loft, e.g. "Q1 plan.pdf"' },
          title: { type: 'string', description: 'With markdown: the document title (page footer and PDF title)' },
          markdown: { type: 'string', description: 'Markdown to turn into a PDF: # headings, paragraphs, - lists, 1. lists, - [ ] tasks, > quotes, ``` code, ---' },
          file_path: { type: 'string', description: 'Absolute path of a local PDF (bridge only)' },
          content_base64: { type: 'string', description: 'The PDF file, base64-encoded' },
          upload_file_id: { type: 'number', description: 'File id returned by an upload link' },
        },
      },
      annotations: WRITE,
      async run({ topic, text, thread_id, filename, title, markdown, file_path, content_base64, upload_file_id }) {
        const sources = [markdown, file_path, content_base64, upload_file_id].filter((v) => v != null && v !== '');
        if (sources.length !== 1) throw new Error('Give exactly one of markdown, file_path, content_base64 or upload_file_id.');
        if (file_path) throw new Error('file_path only works through the local loft-mcp.js bridge, and this connection goes straight to the server. If you can run shell commands, call get_upload_link and upload the file with curl; otherwise ask the user for the content and use markdown.');
        let file;
        if (markdown) ({ file } = await api('POST', '/api/files/markdown', { title: title || (filename ? String(filename).replace(/\.pdf$/i, '') : 'Document'), markdown, filename }));
        else if (content_base64) ({ file } = await api('POST', '/api/files/base64', { filename, data: content_base64 }));
        else ({ file } = await api('GET', `/api/files/${Number(upload_file_id)}`));
        const { message } = await api('POST', `/api/topics/${encodeURIComponent(String(topic).replace(/^#/, ''))}/messages`, { body: text || '', parent_id: thread_id, attachment_ids: [file.id] });
        return `Posted [msg ${message.id}] in #${message.topic_name}${message.parent_id ? ` (thread ${message.parent_id})` : ''} with 📎 ${file.filename} (${file.pages ? `${file.pages} page${file.pages === 1 ? '' : 's'}, ` : ''}${kb(file.size)}): ${BASE}${file.url}`;
      },
    },
    {
      name: 'read_pdf',
      description: 'Read the text of a PDF attached in Loft (by anyone), page by page. Find file ids in read_topic, read_thread, get_activity or search output ("📎 [file 12] name.pdf"), or pass a message id to read that message\'s attachments, or paste a Loft PDF link. Long PDFs come back in parts: call again with the "pages" it suggests.',
      inputSchema: {
        type: 'object',
        properties: {
          file_id: { type: 'number', description: 'Attachment id, from "[file N]"' },
          message_id: { type: 'number', description: 'Read the PDF(s) attached to this message instead' },
          url: { type: 'string', description: 'A Loft PDF link (…/files/<key>/name.pdf)' },
          pages: { type: 'string', description: 'Page or range, e.g. "3" or "10-20" (default: from the start)' },
        },
      },
      annotations: RO,
      async run({ file_id, message_id, url, pages }) {
        let refs = [];
        if (file_id) refs = [String(file_id)];
        else if (url) { const m = String(url).match(/\/files\/([A-Za-z0-9_-]{20,})\//); if (!m) throw new Error('That is not a Loft PDF link'); refs = [m[1]]; }
        else if (message_id) {
          const { message } = await api('GET', `/api/messages/${Number(message_id)}`);
          refs = (message.attachments || []).map((f) => String(f.id));
          if (!refs.length) return `[msg ${message.id}] has no attachments.`;
        } else throw new Error('Give file_id, message_id or url.');
        const content = [];
        for (const ref of refs.slice(0, 5)) {
          const r = await api('GET', `/api/files/${encodeURIComponent(ref)}/text${qs({ pages, include_pdf: 1 })}`);
          const where = r.message ? ` · attached by ${r.message.user_name} in #${r.message.topic_name} [msg ${r.message.id}]` : ' · not attached to a message yet';
          const range = r.pages.length ? `pages ${r.pages[0].page}–${r.pages[r.pages.length - 1].page} of ${r.total_pages}` : `0 of ${r.total_pages} pages`;
          let text = `📎 [file ${r.file.id}] ${r.file.filename} · ${range} · ${kb(r.file.size)}${where}\n${BASE}${r.file.url}\n`;
          if (r.scanned) text += `\nThis PDF has little or no text layer (probably scanned images or slides as pictures), so the text below may be empty or partial.${r.pdf_base64 ? ' The PDF itself is attached to this result as well.' : ' Open the link to view it.'}\n`;
          text += r.pages.map((p) => `\n--- page ${p.page} ---\n${p.text || '(no text on this page)'}`).join('\n');
          if (r.next_page) text += `\n\n[More: call read_pdf again with pages="${r.next_page}-${r.total_pages}"]`;
          content.push({ type: 'text', text });
          if (r.pdf_base64) content.push({ type: 'resource', resource: { uri: `${BASE}${r.file.url}`, mimeType: 'application/pdf', blob: r.pdf_base64 } });
        }
        if (refs.length > 5) content.push({ type: 'text', text: `(${refs.length - 5} more attachment(s) on this message: read them by file_id)` });
        return { content };
      },
    },
    {
      name: 'get_upload_link',
      description: 'Get a one-time link (valid 15 minutes) to upload a PDF from a computer where you can run shell commands, for example in Claude Code. Upload with the curl command it returns, then call attach_pdf with the returned file id as upload_file_id.',
      inputSchema: { type: 'object', properties: { filename: { type: 'string', description: 'Name to show in Loft (optional; defaults to the uploaded name)' } } },
      annotations: WRITE,
      async run({ filename }) {
        const { url } = await api('POST', '/api/files/upload-link', { filename });
        return `Upload link (one use, 15 minutes):\n${url}\n\nRun:\ncurl -sS -X POST --data-binary @"/path/to/file.pdf" "${url}${filename ? '' : '?name=file.pdf'}"\n\nThe reply is JSON with file.id. Then call attach_pdf with upload_file_id set to that id.`;
      },
    },
    {
      name: 'create_topic',
      description: 'Create a new topic (channel).',
      inputSchema: { type: 'object', required: ['name'], properties: { name: { type: 'string', description: 'Short name, lowercase-with-dashes' }, description: { type: 'string' } } },
      annotations: WRITE,
      async run({ name, description }) {
        const { topic } = await api('POST', '/api/topics', { name, description });
        return `Created #${topic.name} (id ${topic.id}).`;
      },
    },
    {
      name: 'list_notes',
      description: 'List shared notes (docs), optionally for one topic, newest first, with excerpts.',
      inputSchema: { type: 'object', properties: { topic: { ...topicArg, description: 'Only notes in this topic (optional)' } } },
      annotations: RO,
      async run({ topic }) {
        const { notes } = await api('GET', `/api/notes${qs({ topic: topic && String(topic).replace(/^#/, '') })}`);
        return notes.length ? `${notes.length} note(s):\n${notes.map(fmtNoteLine).join('\n')}` : 'No notes yet.';
      },
    },
    {
      name: 'read_note',
      description: 'Read the full Markdown content of a note.',
      inputSchema: { type: 'object', required: ['note_id'], properties: { note_id: { type: 'number' } } },
      annotations: RO,
      async run({ note_id }) {
        const { note } = await api('GET', `/api/notes/${note_id}`);
        return `[note ${note.id}] "${note.title}"${note.topic_name ? ` in #${note.topic_name}` : ''} · version ${note.version} · updated ${fmtTime(note.updated_at)}${note.updated_by ? ` by ${note.updated_by}` : ''}\n\n${note.body || '(empty)'}`;
      },
    },
    {
      name: 'create_note',
      description: 'Create a shared note (Markdown doc), e.g. to save a summary, meeting notes, a plan or an organized list of ideas. Supports headings, lists, "- [ ] tasks", **bold**, links.',
      inputSchema: { type: 'object', required: ['title', 'body'], properties: { title: { type: 'string' }, body: { type: 'string', description: 'Markdown content' }, topic: { ...topicArg, description: 'Topic to file it under (optional)' } } },
      annotations: WRITE,
      async run({ title, body, topic }) {
        const { note } = await api('POST', '/api/notes', { title, body, topic: topic && String(topic).replace(/^#/, '') });
        return `Created [note ${note.id}] "${note.title}"${note.topic_name ? ` in #${note.topic_name}` : ''}. Open it in Loft: ${BASE}/#/${note.topic_name ? `t/${note.topic_name}/notes` : 'notes'}/${note.id}`;
      },
    },
    {
      name: 'update_note',
      description: 'Edit a note. mode "append" (default) adds text at the end, which is safest when others may be editing; "prepend" adds at the top; "replace" overwrites the whole body (read it first). Can also rename or move it to a topic.',
      inputSchema: {
        type: 'object', required: ['note_id'],
        properties: {
          note_id: { type: 'number' }, body: { type: 'string', description: 'Markdown text' },
          mode: { type: 'string', enum: ['append', 'prepend', 'replace'] }, title: { type: 'string' },
          topic: { ...topicArg, description: 'Move the note to this topic' },
        },
      },
      annotations: { ...WRITE, destructiveHint: true },
      async run({ note_id, body, mode = 'append', title, topic }) {
        const payload = { title, mode };
        if (body != null) payload.body = body;
        if (topic) payload.topic = String(topic).replace(/^#/, '');
        const { note } = await api('PATCH', `/api/notes/${note_id}`, payload);
        return `Updated [note ${note.id}] "${note.title}" (now version ${note.version}).`;
      },
    },
    {
      name: 'list_ideas',
      description: `List ideas from the Ideas board with status (${STATUSES.join(' → ')}), votes, author and source message.`,
      inputSchema: { type: 'object', properties: { topic: { ...topicArg, description: 'Only ideas in this topic (optional)' }, status: { type: 'string', enum: STATUSES }, assignee: { type: 'string', description: 'Only ideas assigned to this teammate (optional)' } } },
      annotations: RO,
      async run({ topic, status, assignee }) {
        const { ideas } = await api('GET', `/api/ideas${qs({ topic: topic && String(topic).replace(/^#/, ''), status, assignee })}`);
        if (!ideas.length) return 'No ideas match.';
        const by = STATUSES.map((s) => [s, ideas.filter((i) => i.status === s)]).filter(([, l]) => l.length);
        return by.map(([s, l]) => `${s.toUpperCase()} (${l.length})\n${l.map(fmtIdea).join('\n')}`).join('\n\n');
      },
    },
    {
      name: 'create_idea',
      description: 'Add an idea card to the Ideas board. Link it to the chat message it came from with source_message_id when you extract ideas from conversations. Check list_ideas first to avoid duplicates.',
      inputSchema: {
        type: 'object', required: ['title'],
        properties: {
          title: { type: 'string', description: 'Short, specific title' }, details: { type: 'string', description: 'Why it matters, context, open questions' },
          topic: topicArg, status: { type: 'string', enum: STATUSES }, source_message_id: { type: 'number' },
          assignees: { type: 'array', items: { type: 'string' }, description: 'Teammate names who own this idea (optional)' },
        },
      },
      annotations: WRITE,
      async run({ title, details, topic, status, source_message_id, assignees }) {
        const { idea } = await api('POST', '/api/ideas', { title, body: details, topic: topic && String(topic).replace(/^#/, ''), status, source_message_id, assignees });
        return `Added [idea ${idea.id}] "${idea.title}" (${idea.status})${idea.topic_name ? ` in #${idea.topic_name}` : ''}${idea.assignees.length ? `, assigned to ${idea.assignees.map((a) => a.name).join(', ')}` : ''}.`;
      },
    },
    {
      name: 'update_idea',
      description: 'Update an idea: move it between statuses, assign it to teammates, rewrite title/details (e.g. when merging duplicates), or move it to another topic.',
      inputSchema: {
        type: 'object', required: ['idea_id'],
        properties: { idea_id: { type: 'number' }, title: { type: 'string' }, details: { type: 'string' }, status: { type: 'string', enum: STATUSES }, topic: topicArg, assignees: { type: 'array', items: { type: 'string' }, description: 'Replace the owners with these teammate names ([] to clear)' } },
      },
      annotations: WRITE,
      async run({ idea_id, title, details, status, topic, assignees }) {
        const { idea } = await api('PATCH', `/api/ideas/${idea_id}`, { title, body: details, status, assignees, ...(topic ? { topic: String(topic).replace(/^#/, '') } : {}) });
        return `Updated [idea ${idea.id}] "${idea.title}" → ${idea.status}.`;
      },
    },
    {
      name: 'list_events',
      description: 'List events on the team calendar. Always call this before scheduling, to see what exists, check for clashes and get the current date and timezone ("Now:" line).',
      inputSchema: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'Start of range, e.g. "2026-03-01" (default: now)' },
          days: { type: 'number', description: 'How many days from "from" (default 14, max 366)' },
          topic: { ...topicArg, description: 'Only events in this topic (optional)' },
          attendee: { type: 'string', description: 'Only events this teammate is attending (optional)' },
        },
      },
      annotations: RO,
      async run({ from, days = 14, topic, attendee }) {
        const start = new Date(from ? toIso(from, false) : Date.now());
        const end = new Date(start.getTime() + Math.min(Math.max(Number(days) || 14, 1), 366) * 864e5);
        const { events } = await api('GET', `/api/calendar${qs({ from: start.toISOString(), to: end.toISOString(), topic: topic && String(topic).replace(/^#/, ''), attendee })}`);
        return `${nowLine()}\nEvents ${fmtDay(start.getTime())} → ${fmtDay(end.getTime())}${topic ? ` in #${String(topic).replace(/^#/, '')}` : ''}${attendee ? ` with ${attendee}` : ''}:\n${events.length ? events.map(fmtEvent).join('\n') : '(none)'}`;
      },
    },
    {
      name: 'create_event',
      description: 'Add an event to the team calendar. Check list_events first for duplicates and clashes. Only create events the user asked for or confirmed.',
      inputSchema: { type: 'object', required: ['title', 'start'], properties: eventFields },
      annotations: WRITE,
      async run(a) {
        const { event } = await api('POST', '/api/calendar', eventBody(a));
        return `Added:\n${fmtEvent(event)}`;
      },
    },
    {
      name: 'update_event',
      description: 'Change an event: reschedule (start/end; moving start alone keeps the duration), rename, change location, topic, notes or attendees. Only pass the fields to change.',
      inputSchema: { type: 'object', required: ['event_id'], properties: { event_id: { type: 'number' }, ...eventFields } },
      annotations: WRITE,
      async run({ event_id, ...a }) {
        const { event } = await api('PATCH', `/api/calendar/${event_id}`, eventBody(a));
        return `Updated:\n${fmtEvent(event)}`;
      },
    },
    {
      name: 'delete_event',
      description: 'Delete an event from the team calendar. Confirm with the user first.',
      inputSchema: { type: 'object', required: ['event_id'], properties: { event_id: { type: 'number' } } },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
      async run({ event_id }) {
        const { event } = await api('GET', `/api/calendar/${event_id}`);
        await api('DELETE', `/api/calendar/${event_id}`);
        return `Deleted [event ${event.id}] "${event.title}".`;
      },
    },
    {
      name: 'list_decisions',
      description: 'The team\'s decision log: what has been decided, by whom and when, newest first. Check it before proposing a plan, tool or direction so you do not suggest something already settled or ruled out. Read-only: only people can mark a message as decided (☑️ in the message\'s ⋯ menu), so if you spot a missing one, point to its [msg id].',
      inputSchema: { type: 'object', properties: { topic: { ...topicArg, description: `${topicArg.description}. Omit for every topic` }, include_replaced: { type: 'boolean', description: 'Also list older decisions that a newer one replaced. Default false' } } },
      annotations: RO,
      async run({ topic, include_replaced = false }) {
        const { decisions } = await api('GET', `/api/decisions${qs({ topic: topic ? String(topic).replace(/^#/, '') : undefined })}`);
        const live = decisions.filter((d) => !d.message.decision.replaced_by), old = decisions.filter((d) => d.message.decision.replaced_by);
        const line = ({ message: m, thread }) => {
          const d = m.decision, said = m.body.replace(/\s+/g, ' ').trim().slice(0, 500) || (m.attachments[0] ? `(file: ${m.attachments[0].filename})` : '');
          return `- [msg ${m.id}] ${d.text || said}\n    #${m.topic_name} · said by ${m.user.name}${m.via_ai ? ' (via AI)' : ''} · marked decided ${fmtTime(d.at)}${d.by ? ` by ${d.by}` : ''}${d.replaced_by ? ` · REPLACED by msg ${d.replaced_by}` : ''}${m.edited_at > d.at ? ' · message edited since' : ''}${d.text ? `\n    original message: ${said}` : ''}${thread ? `\n    in the thread: ${thread.name}: ${thread.body.replace(/\s+/g, ' ').slice(0, 200)}` : ''}`;
        };
        return `Current decisions (${live.length}):\n${live.map(line).join('\n') || '(none yet)'}${include_replaced ? `\n\nReplaced, no longer in force (${old.length}):\n${old.map(line).join('\n') || '(none)'}` : old.length ? `\n\n(${old.length} older decision${old.length === 1 ? '' : 's'} replaced; pass include_replaced to see them)` : ''}`;
      },
    },
    {
      name: 'pin_message',
      description: 'Pin (or unpin) a message, e.g. a decision or key link, so the team can find it in the Pinned tab.',
      inputSchema: { type: 'object', required: ['message_id'], properties: { message_id: { type: 'number' }, pinned: { type: 'boolean', description: 'Default true' } } },
      annotations: WRITE,
      async run({ message_id, pinned = true }) {
        await api('PATCH', `/api/messages/${message_id}`, { pinned });
        return `${pinned ? 'Pinned' : 'Unpinned'} msg ${message_id}.`;
      },
    },
    {
      name: 'react_to_message',
      description: 'React to a message with an emoji instead of writing a reply (a quick 👍 ✅ 👀 ❤️ 😂 🎉 is often enough). It never removes an existing reaction unless remove is true. Use it when a reaction says all that is needed.',
      inputSchema: { type: 'object', required: ['message_id', 'emoji'], properties: { message_id: { type: 'number' }, emoji: { type: 'string', description: 'One emoji, e.g. 👍' }, remove: { type: 'boolean', description: 'Take this reaction back. Default false' } } },
      annotations: WRITE,
      async run({ message_id, emoji, remove = false }) {
        await api('POST', `/api/messages/${message_id}/reactions`, { emoji, remove: !!remove });
        return `${remove ? 'Removed' : 'Reacted with'} ${emoji} on msg ${message_id}.`;
      },
    },
    {
      name: 'delete_message',
      description: 'Delete a message (and its thread replies and attachments). You can only delete messages that belong to the person you act for, which includes your own earlier replies. This cannot be undone, so only do it when they clearly ask, or to retract something you posted by mistake.',
      inputSchema: { type: 'object', required: ['message_id'], properties: { message_id: { type: 'number' } } },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
      async run({ message_id }) {
        await api('DELETE', `/api/messages/${message_id}`);
        return `Deleted msg ${message_id}.`;
      },
    },
    {
      name: 'get_idea_map',
      description: 'Show the idea map: a graph where each idea is a node (weight 1-5 = how important/discussed) and related ideas are joined by weighted edges (weight 1-5 = how strongly related, with a short reason). People cannot edit it; only the AI does, via update_idea_map. Read this before updating so you extend the map instead of duplicating nodes.',
      inputSchema: { type: 'object', properties: {} },
      annotations: RO,
      async run() {
        const { nodes, edges, unscanned, last } = await api('GET', '/api/map');
        if (!nodes.length) return `The idea map is empty. ${unscanned} message${unscanned === 1 ? '' : 's'} have not been scanned yet.`;
        const name = new Map(nodes.map((n) => [n.id, n.title]));
        const lines = nodes.map((n) => `- [node ${n.id}] ${n.title} (weight ${n.weight}${n.topic_name ? `, #${n.topic_name}` : ''}${n.idea_id ? `, board idea ${n.idea_id}` : ''})${n.summary ? `: ${n.summary}` : ''}`);
        const links = edges.map((e) => `- ${name.get(e.a)} ↔ ${name.get(e.b)} (weight ${e.weight})${e.label ? `: ${e.label}` : ''}`);
        return `IDEAS (${nodes.length})\n${lines.join('\n')}\n\nCONNECTIONS (${edges.length})\n${links.join('\n') || '(none yet)'}\n\n${unscanned} message${unscanned === 1 ? '' : 's'} not yet scanned for ideas.${last ? ` Last updated ${fmtTime(last.at)} by ${last.by}.` : ''}`;
      },
    },
    {
      name: 'unmapped_messages',
      description: 'List chat messages that have not been looked at for the idea map yet (oldest first, skipping AI messages, tiny messages and ones already turned into board ideas). After reading them, pass every id you looked at in update_idea_map "scanned" so they are not shown again, including ones that held no idea.',
      inputSchema: { type: 'object', properties: { topic: { ...topicArg, description: 'Only this topic (optional)' }, limit: { type: 'number', description: 'Default 60, max 150' } } },
      annotations: RO,
      async run({ topic, limit }) {
        const { messages, remaining } = await api('GET', `/api/map/unused${qs({ topic: topic && String(topic).replace(/^#/, ''), limit })}`);
        if (!messages.length) return 'Nothing new: every message has been scanned for the idea map.';
        return `${messages.length} unscanned message${messages.length === 1 ? '' : 's'}${remaining > 0 ? ` (${remaining} more after these)` : ''}:\n\n${messages.map((m) => `#${m.topic_name}${m.parent_id ? ` (thread under msg ${m.parent_id})` : ''}\n${fmtMsg(m)}`).join('\n\n')}`;
      },
    },
    {
      name: 'update_idea_map',
      description: 'Add to or tidy the idea map in one atomic call. Only when the user asked you to update/refresh the map. nodes: ideas to add or update (matched by title, case-insensitive; give "sources" = the message ids the idea came from, "weight" 1-5, a 1-2 sentence "summary", optional "topic"). edges: connections between ideas by title or node id, with "weight" 1-5 and a short "label" saying why they relate. scanned: ids of messages you looked at (also those with no idea). remove_nodes / remove_edges: to merge duplicates or fix mistakes. Group related messages into ONE node rather than one node per message, and connect every new node to at least one other when a real relationship exists.',
      inputSchema: {
        type: 'object',
        properties: {
          nodes: { type: 'array', items: { type: 'object', required: ['title'], properties: { title: { type: 'string', description: 'Short noun phrase, max 80 chars' }, summary: { type: 'string' }, weight: { type: 'number', description: '1-5 importance' }, topic: topicArg, sources: { type: 'array', items: { type: 'number' }, description: 'Message ids this idea came from' }, idea_id: { type: 'number', description: 'Linked Ideas-board card id (optional)' } } } },
          edges: { type: 'array', items: { type: 'object', required: ['from', 'to'], properties: { from: { type: 'string', description: 'Node title or id' }, to: { type: 'string', description: 'Node title or id' }, weight: { type: 'number', description: '1-5 relatedness' }, label: { type: 'string', description: 'Why they are related, max 80 chars' } } } },
          scanned: { type: 'array', items: { type: 'number' }, description: 'Message ids you have looked at' },
          remove_nodes: { type: 'array', items: { type: 'string' }, description: 'Node titles or ids to delete' },
          remove_edges: { type: 'array', items: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } } } },
        },
      },
      annotations: WRITE,
      async run({ nodes, edges, scanned, remove_nodes, remove_edges }) {
        const r = await api('POST', '/api/map/update', { nodes, edges, scanned, remove_nodes, remove_edges });
        return `Idea map updated: ${r.added} added, ${r.updated} updated, ${r.linked} new connection${r.linked === 1 ? '' : 's'}${r.removed ? `, ${r.removed} removed` : ''}. ${r.unscanned} message${r.unscanned === 1 ? '' : 's'} still unscanned${r.unscanned ? ' (call unmapped_messages again)' : ''}.`;
      },
    },
  ];

  // ------------------------------------------------------------------ prompts (show up as slash-commands / templates in clients)
  const prompts = [
    {
      name: 'summarize_topic',
      description: 'Summarize a Loft topic: decisions, open questions, action items, ideas',
      arguments: [{ name: 'topic', description: 'Topic name', required: true }, { name: 'days', description: 'How many days back (default 3)' }],
      text: ({ topic, days = 3 }) => `Summarize the #${String(topic).replace(/^#/, '')} topic in Loft over the last ${days} day(s).
  Use read_topic with hours=${Number(days) * 24} (thread replies included). Then write a concise summary with these sections:
  1. TL;DR (2-3 sentences)
  2. Decisions made (who decided, with [msg id])
  3. Open questions / disagreements
  4. Action items: "- [ ] task (owner)"
  5. New ideas raised
  Show me the summary, then ask whether to save it as a note in that topic (create_note titled "Summary: #topic, <date range>") and whether to add any new ideas to the Ideas board.`,
    },
    {
      name: 'catch_me_up',
      description: 'What did I miss in Loft?',
      arguments: [{ name: 'hours', description: 'How far back (default 24)' }],
      text: ({ hours = 24 }) => `Catch me up on Loft. Call list_topics, then get_activity with hours=${hours}.
  Give me a short digest grouped by topic: what happened, anything that mentions me or needs my reply (quote [msg id]), decisions, and notes or ideas that changed. Put the most important items first. Keep it skimmable.`,
    },
    {
      name: 'update_idea_map',
      description: 'Scan new chat messages and grow the idea map',
      arguments: [{ name: 'topic', description: 'Topic (optional, default: everything)' }],
      text: ({ topic }) => `Update the Loft idea map${topic ? ` using #${String(topic).replace(/^#/, '')}` : ''}.
  1. get_idea_map to see the ideas and connections that already exist.
  2. unmapped_messages${topic ? ` (topic=${topic})` : ''} to read what has not been scanned yet. Read threads with read_thread when a message only makes sense in context.
  3. Group what you read into distinct ideas, proposals, problems and themes. Reuse an existing node when the message is about it (same title) instead of making a near-duplicate, and do not change an existing node's topic or weight unless it is clearly wrong. Skip small talk, but still list those ids in "scanned".
  4. Call update_idea_map once with: nodes (title, 1-2 sentence summary, weight 1-5, topic, sources = message ids), edges between related ideas (weight 1-5 and a short label saying why), and scanned = every message id you read.
  5. If unmapped_messages said more remain, repeat from step 2 (at most 4 rounds). Finish with one or two sentences: how many ideas you added or updated, the strongest connection you found, and anything you were unsure about.`,
    },
    {
      name: 'organize_ideas',
      description: 'Pull ideas out of chat and tidy up the Ideas board',
      arguments: [{ name: 'topic', description: 'Topic (optional, default: whole workspace)' }, { name: 'days', description: 'How many days of chat to scan (default 7)' }],
      text: ({ topic, days = 7 }) => `Help organize ideas in Loft${topic ? ` for #${String(topic).replace(/^#/, '')}` : ''}.
  1. list_ideas${topic ? ` for that topic` : ''} to see the current board.
  2. Scan chat with get_activity (hours=${Number(days) * 24}${topic ? `, topic=${topic}` : ''}) for ideas, proposals and feature requests that are not on the board yet.
  3. Propose: new idea cards (title, 1-2 line details, source [msg id]), duplicates to merge, and status changes (new/exploring/doing/done/parked) with a one-line reason each. Group related ideas into themes.
  4. Ask me to confirm, then apply with create_idea (with source_message_id) and update_idea. Finally offer to write an "Ideas overview" note grouping the themes.`,
    },
    {
      name: 'meeting_notes',
      description: 'Turn a discussion into clean meeting notes',
      arguments: [{ name: 'topic', description: 'Topic name', required: true }, { name: 'hours', description: 'Window in hours (default 4)' }],
      text: ({ topic, hours = 4 }) => `Turn the last ${hours} hours of #${String(topic).replace(/^#/, '')} in Loft into meeting notes.
  Read it with read_topic (hours=${hours}). Write Markdown with: Attendees (who spoke), Agenda/topics covered, Decisions, Action items as "- [ ] task — owner", Follow-ups.
  Then save it with create_note in that topic, titled "Notes: <short subject> (<date>)", and pin the most important decision message with pin_message if there is a clear one (ask first).`,
    },
    {
      name: 'schedule_from_chat',
      description: 'Find meetings and deadlines agreed in chat and put them on the calendar',
      arguments: [{ name: 'topic', description: 'Topic (optional, default: whole workspace)' }, { name: 'days', description: 'How many days of chat to scan (default 7)' }],
      text: ({ topic, days = 7 }) => `Help keep the Loft calendar up to date${topic ? ` for #${String(topic).replace(/^#/, '')}` : ''}.
  1. list_events for the next 30 days${topic ? ` in that topic` : ''} (note the "Now:" line for today's date and timezone).
  2. Scan chat with get_activity (hours=${Number(days) * 24}${topic ? `, topic=${topic}` : ''}) for meetings, calls, launches and deadlines people agreed on.
  3. Propose a list: events to add (title, date/time, attendees, topic, source [msg id]), events whose time changed in chat, and any clashes. Mark anything ambiguous (no time, unclear date) instead of guessing.
  4. Ask me to confirm, then apply with create_event / update_event. Put the source [msg id] in each event's description.`,
    },
  ];

  // One JSON-RPC message in, the response out (null for notifications).
  async function handle(msg) {
    const { id, method, params = {} } = msg || {};
    const isRequest = id !== undefined && id !== null;
    const ok = (result) => (isRequest ? { jsonrpc: '2.0', id, result } : null);
    const err = (code, message) => (isRequest ? { jsonrpc: '2.0', id, error: { code, message } } : null);
    try {
      switch (method) {
        case 'initialize':
          return ok({
            protocolVersion: params.protocolVersion || '2025-06-18',
            capabilities: { tools: { listChanged: false }, prompts: { listChanged: false }, resources: {} },
            serverInfo: { name: 'loft', title: 'Loft', version: VERSION },
            instructions: INSTRUCTIONS,
          });
        case 'ping': return ok({});
        case 'tools/list': return ok({ tools: tools.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations })) });
        case 'tools/call': {
          const tool = tools.find((t) => t.name === params.name);
          if (!tool) return err(-32602, `Unknown tool: ${params.name}`);
          try {
            const out = await tool.run(params.arguments || {});
            return ok({ content: typeof out === 'string' ? [{ type: 'text', text: out }] : out.content });
          }
          catch (e) { return ok({ content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true }); }
        }
        case 'prompts/list': return ok({ prompts: prompts.map(({ name, description, arguments: args }) => ({ name, description, arguments: args })) });
        case 'prompts/get': {
          const p = prompts.find((x) => x.name === params.name);
          if (!p) return err(-32602, `Unknown prompt: ${params.name}`);
          return ok({ description: p.description, messages: [{ role: 'user', content: { type: 'text', text: p.text(params.arguments || {}) } }] });
        }
        case 'resources/list': return ok({ resources: [] });
        case 'resources/templates/list': return ok({ resourceTemplates: [] });
        default:
          if (method && method.startsWith('notifications/')) return null;
          return err(-32601, `Method not found: ${method}`);
      }
    } catch (e) {
      return err(-32603, e.message);
    }
  }
  return { handle };
}
