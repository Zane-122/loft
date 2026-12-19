#!/usr/bin/env node
/*
 * Loft MCP bridge, for AI apps that only run local (stdio) MCP servers.
 * It forwards every request to your Loft server's /mcp endpoint, where the tools live,
 * so this file never needs updating: new tools appear when the server is updated.
 * Single file, zero dependencies, Node 18+.
 *
 * Config (env vars override the values baked in when downloaded from Loft):
 *   LOFT_URL    e.g. https://loft.example.com
 *   LOFT_TOKEN  your sign-in key (Loft → Connect AI)
 *
 * Claude Desktop config:  { "mcpServers": { "loft": { "command": "node", "args": ["/full/path/loft-mcp.js"] } } }
 * Claude Code:            claude mcp add loft -- node /full/path/loft-mcp.js
 */
'use strict';

const BAKED_URL = "%%LOFT_URL%%";
const BAKED_TOKEN = "%%LOFT_TOKEN%%";
const baked = (v) => (v.startsWith('%%') ? '' : v);
const BASE = (process.env.LOFT_URL || baked(BAKED_URL) || 'http://localhost:4321').replace(/\/+$/, '');
const TOKEN = process.env.LOFT_TOKEN || baked(BAKED_TOKEN);
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || '';

const log = (...a) => process.stderr.write(`[loft-mcp] ${a.join(' ')}\n`);
const write = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const errorFor = (msg, message) => (msg && msg.id != null ? { jsonrpc: '2.0', id: msg.id, error: { code: -32000, message } } : null);

// Local files: a tool argument "file_path" is read here, on the user's computer, and sent as
// content_base64, because the server can't see this machine's disk.
async function inlineLocalFile(msg) {
  const args = msg && msg.method === 'tools/call' && msg.params && msg.params.arguments;
  if (!args || typeof args.file_path !== 'string' || !args.file_path) return;
  // import() works whether this file is loaded as CommonJS or as an ES module
  const [fs, path, os] = await Promise.all([import('node:fs'), import('node:path'), import('node:os')]);
  const p = path.resolve(args.file_path.replace(/^~(?=$|[\\/])/, os.homedir()));
  const st = fs.statSync(p);
  if (!st.isFile()) throw new Error(`Not a file: ${p}`);
  if (st.size > 25 * 1024 * 1024) throw new Error(`${path.basename(p)} is over 25 MB`);
  args.content_base64 = fs.readFileSync(p).toString('base64');
  if (!args.filename) args.filename = path.basename(p);
  delete args.file_path;
}

let sessionId = null;
async function forward(msg) {
  try { await inlineLocalFile(msg); } catch (e) { return errorFor(msg, `Could not read the file: ${e.message}`); }
  if (!TOKEN) return errorFor(msg, 'No Loft sign-in key configured. Download this file from Loft → Connect AI, or set LOFT_TOKEN.');
  let res;
  try {
    res = await fetch(`${BASE}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${TOKEN}`, 'X-Loft-TZ': TZ, 'X-Loft-Bridge': '1', ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}) },
      body: JSON.stringify(msg),
    });
  } catch (e) {
    return errorFor(msg, `Could not reach Loft at ${BASE}. Is the server running? (${e.message})`);
  }
  if (res.headers.get('mcp-session-id')) sessionId = res.headers.get('mcp-session-id');
  if (res.status === 202) return null;
  const data = await res.json().catch(() => null);
  if (res.status === 404) return errorFor(msg, `This Loft server is too old for this bridge (no /mcp endpoint). Update the server.`);
  if (!data) return errorFor(msg, `Loft returned HTTP ${res.status}`);
  if (data.error && data.id == null) return errorFor(msg, data.error.message); // e.g. a wrong sign-in key
  return data;
}

let buf = '';
const pending = new Set();
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    const job = forward(msg).then((out) => { if (out) write(out); }).catch((e) => log('error', e.message));
    pending.add(job); job.finally(() => pending.delete(job));
  }
});
process.stdin.on('end', async () => { await Promise.allSettled([...pending]); process.exit(0); });
log(`ready · forwarding to ${BASE}/mcp${TOKEN ? '' : ' · WARNING: no LOFT_TOKEN set'}`);
