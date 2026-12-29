# Loft

Chat, shared notes and an ideas board for a small team. It comes as a **desktop app for Mac, Windows and Linux**, works in the browser too, and includes an **MCP server** so Claude (or any MCP-capable AI) can summarize conversations and organize ideas with you.

## How it fits together

```
 Desktop app (Mac/Win/Linux) ─┐
 Browser ─────────────────────┼──►  Loft server  (one per team, hosted online)
 Claude (MCP at /mcp) ────────┘     messages · notes · ideas · calendar · live updates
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
| **Topics** | Channels such as `#product` and `#launch`. Each one has its own **Chat · Notes · Ideas · Pinned** tabs. Unread badges, archive, rename. Point at a topic and press **＋** to put a subtopic inside it, like `#product/bugs`, with a chat, notes, ideas and calendar of its own. Subtopics are folded away: press the arrow next to a topic to show them. Point at a topic and press the pin (or press it at the top of the topic) to keep it at the top of your own list, on all your devices. |
| **Direct messages** | Click a teammate in the sidebar to write to them. Only the two of you can see it, and so can your own AI if you ask it something there with `@claude`, for that one answer. Click **Claude** to talk to your own AI in private: no `@` needed, and you can write from your phone while the desktop app on your computer answers. **Add to a topic** on any direct message puts a copy of that one message, with its files, in a topic or subtopic. |
| **Calls** | 📞 at the top of a topic or a direct message starts a voice call. A direct message rings the other person; in a topic everyone sees that a call is going on and can join, up to 8 people. On a computer you can share your screen, and phones can watch. There is no video calling. The call stays with you while you look around in Loft. Sound and screen go straight between people's devices, encrypted, and nothing is recorded. See [Calls](#calls) for the one thing to set up. |
| **Threads** | Reply in a side panel so the main chat stays tidy. |
| **Messages** | Markdown with a formatting bar (⌘B, ⌘I, ⌘E, ⌘K), @mention and #topic suggestions as you type, quick reactions on hover, edit (↑ edits your last one), delete, pin, copy a link to a message. **Move to another topic** in a message's menu takes it, with its replies, out of one topic and into another; press **Select more** there to move several at once. Messages appear the moment you send them (with Try again if the network drops), unsent text is kept per topic, you see who is typing, a red **New** line marks where you left off, and a button takes you back to the newest messages. |
| **Remind me** | ⏰ in a message's menu brings it back when you can deal with it: in an hour, tomorrow morning, or any time you pick. You get a notification (and a push on iPhone), and it waits on your private **Later** page until you mark it done. |
| **Send later** | Write a message, tap 🕒 and pick when it goes out. It is sent by the server, so your computer can be off. Edit, send now or cancel it from **Planned**. |
| **Plans** | **Planned → + Plan**: post a message, remind yourself or have your own AI do something, once or every day, weekday, week or month. Messages and reminders go out on time, even if your computer is off. A task for your AI needs your computer on with the Loft desktop app open; if it is off at that time, the task runs once when you're back. The answer is posted in a topic or shown only to you. You can also just ask: `@claude every Friday at 3pm ask #general for demos`. |
| **Polls** | 📊 in the message box asks the team a question with 2 to 10 choices. One tap to vote, live results, and you can end it when it's settled. |
| **Message → Idea / Note** | 💡 turns a message into an idea card linked to its source. 📝 quotes it into a note. |
| **Notes** | Shared Markdown docs with live autosave. A note opens ready to read; press **Edit** to change it. If two edits clash you get a banner to resolve it. Clickable checklists. |
| **Talk into a note** | Press 🎙 **Talk** in Notes and just talk. Your words appear as you say them, and when you press **Done** your own AI turns them into a tidy note: headings, short bullets, a to-do list with names and dates. Talk into a note that already has text and the new things are worked in. What you said stays under the note, and **Undo** brings the old text back. Talked on your phone? The AI on your computer picks it up once the desktop app is open. Loft never saves any sound. The Mac app (macOS 26, Apple silicon) and the iPhone app (iOS 26) do the listening on the device; Chrome, Edge and Safari use the browser's own speech recognition, which may send the sound to Google, Microsoft or Apple. Elsewhere, such as in the Windows app, use the computer's dictation (Windows + H) or the microphone on the keyboard. It hears whatever the microphone hears and can't tell people apart. |
| **PDF attachments** | Attach PDFs to any message with 📎 or by dropping them on the message box (up to 25 MB, 10 per message). They open in the browser's PDF viewer. The AI can read PDFs anyone attached and can attach its own, including turning a summary or report into a PDF. |
| **Your own AI in Loft** | In the desktop app, open ✦ Connect AI and switch on `@claude` (Claude Code) and/or `@chat` (OpenAI's Codex CLI). Then write `@claude …` or `@chat …` in any message: your own AI, signed in on your computer (no API key), reads what it needs through Loft's tools and replies in the thread as **“Zane's Claude”** / **“Zane's Chat”** (your name, its own ✦ avatar), not as you. Ask it to change something it made and it changes that message instead of posting another. Only your own messages can trigger it and it works while the app is open. Claude gets Loft's tools only; Codex also has read-only access to files on your computer. |
| **Catch me up** | In the desktop app, press ✦ Catch me up on the New page. Your own AI reads what you missed and lists what's waiting on you, what was decided and what changed, each linked to its message. Only you see it, and for this it gets a key that can read but not post. |
| **Living messages** | Ask an AI for something live and it posts a small working card in the chat: *“@claude make a countdown to our launch”*, *“a tic tac toe board”*, *“let everyone pick a lunch order”*. Everyone sees and uses the same card and it updates for the whole team at once. Ask for a change and the same card changes, or ask what people answered. Only AIs can make them. Each card runs sealed off: no internet, and no access to your account or keys. |
| **Ideas board assignees** | Assign any idea to one or more teammates (in the idea's dialog). Cards show their avatars, and a filter switches between Everyone, Mine and Unassigned. The AI can assign and filter too. |
| **Your stats** | 📊 in the sidebar: your top topics, how much and when you write, who you talk with most, the reactions you got and your most-liked message, for the last 7 days, 30 days or all time. Everyone has their own and only you can see yours. |
| **On your phone** | The web app has a phone layout (slide-out menu, bottom sheets, touch actions) and installs from Safari with **Share → Add to Home Screen**. A native iOS app is in `ios/` (see `ios/README.md`). |
| **Calendar** | A team calendar (📅 in the sidebar) plus a Calendar tab in each topic. Month and week views. Drag across days (or hours in week view) to create an event, drag an event to move it, drag its edge to make it longer; every change can be undone. Multi-day events show as one bar. Click an event for a quick card (edit, duplicate, delete). Keys: T today, ←/→, M/W, N new. Events added or changed by AI are marked ✦. |
| **Ideas board** | New → Exploring → Doing → Done / Parked. Drag cards between columns and upvote them. |
| **Search & jump** | ⌘K / Ctrl+K jumps to any topic, page or person, and searches messages, notes and ideas. Narrow it with `from:zane`, `in:product`, `has:image`, `has:file`, `has:link`, `has:poll` or `has:live`. |
| **Pictures** | Images show right in the chat. Click for a full-screen viewer: arrow keys or swipe for the next one, click to zoom. |
| **Account page** | Click your name: photo, colour, name, status, notifications, theme (22 to pick from, light and dark), connected AIs and your sign-in key. **New key** signs out your other devices and AIs if a key leaks. |
| **Status** | Set "🎧 Focusing" for an hour (under your name) and optionally pause your notifications. It ends by itself, and urgent messages still get through. |
| **Urgent** | Tap 🚨 in the message box to mark a message urgent. It gets a red marker and badge. |
| **Desktop** | Native notifications for @mentions and thread replies, an unread count on the dock/taskbar icon, and remembered window size. Links to a message or a note open on that page in the app; from a browser they can too, with version 1.6.0 or newer. |

## Connect Claude (MCP)

The MCP tools live **on the Loft server** at `/mcp`. Each person connects once, and new tools reach everyone automatically when you update the server. Nobody re-downloads anything.

In the app, click **✦ Connect AI**. It shows ready-to-copy setup for each option, with your server address, sign-in key and timezone already filled in:

- **Claude app (desktop, web, mobile):** Settings → Connectors → Add custom connector, then paste the URL shown, `https://your-loft/mcp/<your-key>?tz=<your-timezone>`. The server must be online over HTTPS. The URL contains your key, so keep it private.
- **Claude Code:**
  ```bash
  claude mcp add --transport http loft https://your-loft/mcp --header "Authorization: Bearer <your-key>" --header "X-Loft-TZ: America/New_York"
  ```
- **Other AI apps that only run local MCP servers:** download `loft-mcp.js`, a small bridge that just forwards to `/mcp`, so it never needs updating. Point the app at `node /full/path/to/loft-mcp.js`.

**Tools:** `list_topics`, `read_topic`, `read_thread`, `get_activity`, `search`, `post_message` (also schedules messages and starts polls), `edit_message`, `post_live_message`, `read_live_message`, `update_live_message`, `remind_me`, `list_later`, `create_schedule`, `update_schedule`, `delete_schedule`, `create_topic`, `list_notes`, `read_note`, `create_note`, `update_note`, `list_ideas`, `create_idea`, `update_idea`, `read_pdf`, `attach_pdf`, `get_upload_link`, `list_events`, `create_event`, `update_event`, `delete_event`, `pin_message`
**Prompts:** `summarize_topic`, `catch_me_up`, `organize_ideas`, `meeting_notes`, `schedule_from_chat`

**Reading PDFs:** `read_pdf` returns the text of any attached PDF, page by page, by file id (shown as `[file N]` in messages), message id or link. Long PDFs come back in parts. Scanned PDFs have no text to extract, so the AI gets the PDF itself instead, if its app supports that.

**PDFs from the AI:** `attach_pdf` takes Markdown (Loft turns it into a PDF, which is best for summaries and reports), a local file path (through the `loft-mcp.js` bridge only), base64 bytes, or a file sent to a one-time link from `get_upload_link`. That last option suits Claude Code, which can upload with `curl`.

Calendar times use your timezone (from the connector URL or header, or your computer's timezone for the bridge), so "tomorrow at 3pm" means your 3pm. If none is given, UTC is used.

Anything the AI writes is labelled **✦ via AI**.

Once an AI app connects, the **Connect AI** button turns green and reads **AI connected**. Its dialog lists each connected app and when it was last used. "Connected" means the app used your key in the last 30 days.

## Server settings (env vars)

| Var | Default | |
|---|---|---|
| `LOFT_INVITE_CODE` | *(none)* | Required to join. **Set this for any internet-facing server.** |
| `LOFT_REQUIRE_INVITE` | `1` in Docker | Refuse to start without an invite code |
| `LOFT_WORKSPACE_NAME` | `Loft` | Shown in the UI |
| `LOFT_DOWNLOAD_URL` | *(none)* | Desktop download link shown in the invite dialog |
| `LOFT_TURN_KEY_ID`, `LOFT_TURN_KEY_TOKEN` | | Cloudflare relay for calls, see [Calls](#calls) |
| `LOFT_TRUST_PROXY` | `1` in Docker | Trust `X-Forwarded-*` headers from your host's proxy |
| `LOFT_DATA_DIR` | `./data` (`/data` in Docker) | SQLite database location; back this up |
| `PORT` | `4321` | |

## Calls

Calls work without any setup for most people. The sound and the shared screen go straight between people's devices, so they cost your server next to nothing. About one call in five can't connect directly, because of the networks people are on, and needs a relay in between. Loft uses Cloudflare's for that, which is free for the first 1,000 GB a month:

1. In the [Cloudflare dashboard](https://dash.cloudflare.com/), open **Realtime → TURN** and create a TURN key.
2. On your server, set `LOFT_TURN_KEY_ID` to the key's ID and `LOFT_TURN_KEY_TOKEN` to its API token. Both stay on the server; people's devices only get a password that works for a day.

Calls need HTTPS (or `localhost`), a microphone, and, in the desktop app, a version newer than 1.4.0. In a direct call two people's devices learn each other's internet address, as in any call app that connects directly.

## Security model

This is built for a small, trusted team. Joining needs the invite code, and repeated wrong codes are rate-limited. Each person gets a random sign-in key that is stored on their device. If a key leaks, make a new one on the account page: the old key stops working everywhere at once. There are no passwords, so anyone who has someone's key, or their `loft-mcp.js`, can act as them. Every member can see everything and can see the invite code. Connector URLs (`/mcp/<key>`) contain the key too, so treat them like a password. Attached PDFs are served at long random links (`/files/<random>/name.pdf`) that anyone with the link can open, much like a shared doc link. PDFs are stored in `LOFT_DATA_DIR/files`, so keep that on the persistent volume. To lock someone out, change `LOFT_INVITE_CODE` and remove their row from the `users` table. Always serve the server over HTTPS.

## Development

Server (Node 22.13+; one dependency, unpdf, for reading PDFs):
```bash
npm install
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
pdf.js                Markdown → PDF writer (no dependencies)
live.js               living messages: checks a card's code and seals it off
mcp/core.js           MCP tools and prompts, served by server.js at /mcp
mcp/loft-mcp.js       stdio bridge to /mcp for local-only AI apps (zero deps)
desktop/              Electron app: main.js, preload.js, setup screen, icon
desktop/voice/        Mac speech helper for Talk (Swift). Build it with `npm run voice` in desktop/ (needs Xcode 26)
Dockerfile, render.yaml, .github/workflows/release.yml
```
