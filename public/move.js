/* Moving messages to another topic. They leave the old one and turn up in the new one as they were, at the time they were written. */
const canMove = (m) => m && !m.pending && !dmOf(m.topic_id); // direct messages have "Add to a topic" instead

function moveModal(msgs) {
  const one = msgs[0], many = msgs.length > 1, replies = msgs.reduce((n, m) => n + (m.reply_count || 0), 0);
  const peek = (m) => esc(plain(m.live && m.body === m.live.title ? `✦ ${m.live.title}` : messageText(m)).slice(0, many ? 90 : 300)) || (m.attachments.length ? `📎 ${esc(m.attachments[0].filename)}` : '');
  const card = many
    ? msgs.slice(0, 4).map((m) => `<div class="move-line"><b>${esc(authorName(m))}</b> ${peek(m)}</div>`).join('') + (msgs.length > 4 ? `<div class="muted small">and ${msgs.length - 4} more</div>` : '')
    : `<div class="shared-head">${one.agent ? '<span class="avatar xs agent">✦</span>' : avatar(one.user, 'xs')}<b>${esc(authorName(one))}</b><span class="muted">${dayLabel(one.created_at)}, ${timeLabel(one.created_at)}</span></div><div class="shared-peek">${peek(one)}</div>`;
  const note = one.parent_id ? 'It leaves this thread and becomes its own message there.' : replies ? `${replies === 1 ? 'The reply moves' : `All ${replies} replies move`} too.` : '';
  const more = !many && !S.picking && !one.parent_id && $(`#main-msg-${one.id}`);
  const m = openModal(`<h3>Move ${many ? `${msgs.length} messages` : 'message'}</h3>
    <div class="shared-msg">${card}</div>
    <label>To<select name="topic" required><option value="" disabled selected>Choose a topic</option>${topicOptions(null, (t) => t.id === one.topic_id)}</select></label>
    ${note ? `<p class="muted small" style="margin:0">${note}</p>` : ''}
    <div class="actions">${more ? '<button type="button" class="btn left" data-more>Select more</button>' : ''}<button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Move</button></div>`, { form: true });
  if (more) $('[data-more]', m).onclick = () => { closeModal(); startPicking(one.id); };
  m.onsubmit = async (e) => {
    e.preventDefault(); const go = $('button.primary', m); go.disabled = true;
    try {
      const r = await api('POST', '/api/messages/move', { ids: msgs.map((x) => x.id), topic: m.topic.value });
      closeModal(); stopPicking(); messagesMoved({ topic_id: r.topic.id, ids: r.messages.map((x) => x.id), messages: r.messages });
      toast(`Moved to #${r.topic.name}`, { action: 'Show', onAction: () => loftGo(`#/m/${r.messages[0].id}`) });
    } catch (err) { go.disabled = false; fail(err); }
  };
  m.topic.focus();
}

// ---- several at once: tap the messages you want
let pickedLast = null;
function startPicking(id) { S.picking = new Set([id]); pickedLast = id; pickBar(); renderMessages(); }
function stopPicking() { if (!S.picking) return; S.picking = null; pickBar(); renderMessages(); }
function pickBar() {
  const old = $('#pick-bar'), n = S.picking && S.picking.size;
  document.body.classList.toggle('picking', !!S.picking);
  if (!S.picking) { if (old) old.remove(); return; }
  const el = old || document.createElement('div'); el.id = 'pick-bar'; el.className = 'pick-bar';
  el.innerHTML = `<span><b>${n}</b> selected</span><span class="spacer"></span><button type="button" class="btn" data-action="pick-stop">Cancel</button><button type="button" class="btn primary" data-action="pick-move" ${n ? '' : 'disabled'}>Move…</button>`;
  if (!old) $('#main-body').append(el);
}
document.addEventListener('click', (e) => {
  if (!S.picking || !e.target.closest) return;
  const row = e.target.closest('#messages .msg[data-id]'); if (!row) return;
  e.preventDefault(); e.stopPropagation(); // while you're picking, a tap on a message does nothing else
  const id = Number(row.dataset.id), at = (x) => S.messages.findIndex((m) => m.id === x); if (!canMove(findMsg(id))) return;
  const on = !S.picking.has(id), a = at(pickedLast), b = at(id);
  const ids = e.shiftKey && a >= 0 ? S.messages.slice(Math.min(a, b), Math.max(a, b) + 1).filter(canMove).map((m) => m.id) : [id];
  for (const x of ids) if (on || ids.length > 1) S.picking.add(x); else S.picking.delete(x);
  pickedLast = id; getSelection().removeAllRanges(); pickBar(); renderMessages();
}, true);
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]'); if (!el) return;
  switch (el.dataset.action) {
    case 'move-msg': { const m = findMsg(el.dataset.id); return canMove(m) && moveModal([m]); }
    case 'pick-stop': return stopPicking();
    case 'pick-move': return moveModal(S.messages.filter((m) => S.picking.has(m.id)));
  }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.picking && !$('#modal-root').innerHTML) { e.stopPropagation(); stopPicking(); } }, true);

// ---- someone moved something
let movedCount = 0; // so a list that was asked for just before doesn't bring them back
function messagesMoved(ev) {
  movedCount++;
  const ids = new Set(ev.ids), here = S.route.tab === 'chat' && S.route.topicId === ev.topic_id;
  for (const m of ev.messages) threadMoved(m);
  if (S.picking) { for (const id of ids) S.picking.delete(id); if (S.picking.size) pickBar(); else stopPicking(); }
  if (S.chatLoad) loadChat().catch(fail); // it was still loading: ask again
  else {
    const was = S.messages.filter((m) => !ids.has(m.id)), real = was.filter((m) => !m.pending);
    const add = here ? ev.messages.filter((m) => !S.hasMore || !real.length || m.id > real[0].id) : []; // older ones come when you scroll up
    if (add.length || was.length !== S.messages.length) { S.messages = [...[...real, ...add].sort((a, b) => a.id - b.id), ...was.filter((m) => m.pending)]; renderMessages(); if (add.length) markRead(); }
  }
  const t = S.thread, root = t && ev.messages.find((m) => m.id === t.root.id);
  if (root) {
    t.root = root;
    for (const r of t.replies) { r.topic_id = root.topic_id; r.topic_name = root.topic_name; if (r.payload) r.payload.topicId = root.topic_id; }
    $('#thread-panel .thread-head .muted').textContent = placeOf(root);
    if (document.body.classList.contains('thread-window')) document.title = `Thread · ${placeOf(root)}`;
    renderThreadMessages();
  } else if (t && t.replies.some((r) => ids.has(r.id))) { t.replies = t.replies.filter((r) => !ids.has(r.id)); renderThreadMessages(); }
  if (S.route.tab === 'pins') loadPins(true);
  refreshTopics(); newSoon();
}
