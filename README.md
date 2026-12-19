# Loft

Chat, shared notes and an ideas board for a small team. It comes as a **desktop app for Mac, Windows and Linux**, works in the browser too, and includes an **MCP server** so Claude (or any MCP-capable AI) can summarize conversations and organize ideas with you.

## How it fits together

```
 Desktop app (Mac/Win/Linux) ─┐
 Browser ─────────────────────┼──►  Loft server  (one per team, hosted online)
 Claude via loft-mcp.js ──────┘     messages · notes · ideas · live updates
```

Your team shares **one Loft server** on the internet. Everyone installs the desktop app from this repo's [Releases page](https://github.com/Zane-122/loft/releases/latest), pastes the team's invite link, and they're in, from anywhere.

---

## 1. Put your team's server online

Pick one:

**Render (easiest).** Push this repo to GitHub, then in Render choose **New → Blueprint** and select the repo. `render.yaml` sets up everything, including a persistent disk and a random invite code. It needs the *Starter* plan (about $7/mo) because the free plan has no disk, so your data would be wiped.

**Railway.** In Railway, choose **New Project → Deploy from GitHub repo** and pick this repo. It builds from the `Dockerfile` and uses `railway.json` for the health check. Then, on the service:
1. **Add a volume** (right-click the service, or ⌘K → "Volume") mounted at **`/data`**. Without it, every redeploy wipes your messages.
2. **Variables**: add `LOFT_INVITE_CODE` with a long random value. The server won't start without it. You can also set `LOFT_WORKSPACE_NAME` and `LOFT_DOWNLOAD_URL`.
3. **Settings → Networking → Generate Domain** to get your public `https://….up.railway.app` address.

**Any Docker host** (Fly.io, a VPS):
```bash
docker build -t loft .
docker run -d -p 4321:4321 -v loft-data:/data -e LOFT_INVITE_CODE=pick-a-long-secret loft
```
Put HTTPS in front of it. Fly, Railway and Render do this for you.

**Try it from your own computer** (free, no account needed; the link changes each time):
```bash
LOFT_INVITE_CODE=pick-a-secret npm start
```
```bash
cloudflared tunnel --url http://localhost:4321
```
This gives you a public `https://….trycloudflare.com` link. It works only while your computer is on.

Once it's running, open it in a browser, join, and click **＋ Invite teammates** to get the invite link.

## 2. Publish the desktop app on GitHub

1. Create a GitHub repo and push this folder to it.
2. Tag a release:
   ```bash
   git tag v1.0.0
   ```
   ```bash
   git push origin v1.0.0
   ```
3. GitHub Actions (`.github/workflows/release.yml`) builds `Loft-…-mac-universal.dmg`, `Loft-…-win-*.exe`, `.AppImage` and `.deb`, and attaches them to a Release. It takes about 10 minutes.
4. Optional: on the server, set `LOFT_DOWNLOAD_URL=https://github.com/Zane-122/loft/releases/latest` so the invite dialog links to the downloads.

> **Unsigned builds:** without paid Apple/Microsoft code-signing certificates, people see a warning on first launch.
> **Mac:** right-click Loft.app, choose **Open**, then **Open** again. If macOS says the app is "damaged", run `xattr -cr /Applications/Loft.app`.
> **Windows:** click **More info**, then **Run anyway**.

### Shipping updates

There are two kinds of update, and neither needs anyone to uninstall:

- **Features and fixes to chat, notes and ideas** (`server.js`, `public/`): push to `main`. Railway or Render redeploys, and everyone gets the change the next time the app reloads. The desktop app shows the interface from your server, so it is always current.
- **Desktop app changes** (`desktop/`): bump the version with a tag, for example `git tag v1.1.0` then `git push origin v1.1.0`. Installed apps check GitHub every few hours (and from **Check for Updates…** in the menu):
  - **Windows / Linux AppImage:** downloads in the background, then installs on restart.
  - **Mac:** shows a prompt with a download link. Open the new .dmg and drag Loft into Applications, then choose *Replace*. Apple only lets *signed* apps replace themselves; with an Apple Developer certificate this becomes fully automatic too.

Your workspace and sign-in survive updates and reinstalls.

> Auto-update reads this repo's Releases, so the repo must be **public** for installed apps to see new versions.

## 3. Invite the team

Send the invite link. Teammates either open it in a browser, or install the desktop app and paste the link when it asks for a workspace. To switch servers later, use **File → Switch Workspace…**.

---

## Features

| | |
|---|---|
| **Topics** | Channels such as `#product` and `#launch`. Each one has its own **Chat · Notes · Ideas · Pinned** tabs. Unread badges, archive, rename. |
| **Threads** | Reply in a side panel so the main chat stays tidy. |
| **Messages** | Markdown, @mentions, #topic links, reactions, edit (↑ edits your last one), delete, pin. |
| **Message → Idea / Note** | 💡 turns a message into an idea card linked to its source. 📝 quotes it into a note. |
| **Notes** | Shared Markdown docs with live autosave. If two edits clash you get a banner to resolve it. Clickable checklists. |
| **Ideas board** | New → Exploring → Doing → Done / Parked. Drag cards between columns and upvote them. |
| **Search** | ⌘K / Ctrl+K across messages, notes and ideas. |
| **Desktop** | Native notifications for @mentions and thread replies, an unread count on the dock/taskbar icon, and remembered window size. |

## Connect Claude (MCP)

In the app, click **✦ Connect AI** and then **Download loft-mcp.js**. That copy has your server address and sign-in key built in, so keep it private. Then:

**Claude Desktop**: Settings → Developer → Edit Config:
```json
{ "mcpServers": { "loft": { "command": "node", "args": ["/full/path/to/loft-mcp.js"] } } }
```

**Claude Code**:
```bash
claude mcp add loft -- node /full/path/to/loft-mcp.js
```

**Tools:** `list_topics`, `read_topic`, `read_thread`, `get_activity`, `search`, `post_message`, `create_topic`, `list_notes`, `read_note`, `create_note`, `update_note`, `list_ideas`, `create_idea`, `update_idea`, `pin_message`
**Prompts:** `summarize_topic`, `catch_me_up`, `organize_ideas`, `meeting_notes`

Anything the AI writes is labelled **✦ via AI**.

## Server settings (env vars)

| Var | Default | |
|---|---|---|
| `LOFT_INVITE_CODE` | *(none)* | Required to join. **Set this for any internet-facing server.** |
| `LOFT_REQUIRE_INVITE` | `1` in Docker | Refuse to start without an invite code |
| `LOFT_WORKSPACE_NAME` | `Loft` | Shown in the UI |
| `LOFT_DOWNLOAD_URL` | *(none)* | Desktop download link shown in the invite dialog |
| `LOFT_TRUST_PROXY` | `1` in Docker | Trust `X-Forwarded-*` headers from your host's proxy |
| `LOFT_DATA_DIR` | `./data` (`/data` in Docker) | SQLite database location; back this up |
| `PORT` | `4321` | |

## Security model

This is built for a small, trusted team. Joining needs the invite code, and repeated wrong codes are rate-limited. Each person gets a random sign-in key that is stored on their device. There are no passwords, so anyone who has someone's key, or their `loft-mcp.js`, can act as them. Every member can see everything and can see the invite code. To lock someone out, change `LOFT_INVITE_CODE` and remove their row from the `users` table. Always serve the server over HTTPS.

## Development

Server (no dependencies; Node 22.13+):
```bash
npm start
```

Desktop app:
```bash
cd desktop && npm install
```
```bash
npm start
```

Build installers for your current OS into `desktop/dist/`:
```bash
npm run dist
```

```
server.js             API, SQLite storage, live events, MCP download
public/               web app (also what the desktop app shows)
mcp/loft-mcp.js       MCP server for Claude / other AIs (stdio, zero deps)
desktop/              Electron app: main.js, preload.js, setup screen, icon
Dockerfile, render.yaml, .github/workflows/release.yml
```
