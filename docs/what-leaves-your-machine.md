# What Leaves Your Machine?

Digital Seed is local-first: the repo, templates, personal context files, local indexes, logs, and generated outputs live on your computer by default. There is no Digital Seed hosted account, background cloud service, telemetry pipeline, or central database.

The important caveat is that **your AI agent and optional integrations may send data out when you ask them to do work**. This page explains the boundary.

> For a live view of *your* current posture — what's stored, what's configured to leave, and what your agent must ask you before doing — run **`bun run seed whoami`**.

## By default, Digital Seed itself does not upload your files

A fresh clone plus the first-run path keeps your personal data local:

```bash
bun install
bun run seed onboard
bun run seed doctor
bun run seed first-prompt
```

Those commands read local files and print local guidance. They do not create an account, sync your notes, upload your `user/` folder, or send telemetry to this project.

### Digital Seed's own network calls — full list

Digital Seed itself only initiates outbound network traffic in a handful of well-defined places:

| Command / step | Endpoint | What is sent | When |
| --- | --- | --- | --- |
| `bun install` | The public npm registry (default: `https://registry.npmjs.org`) | Package names and versions from `package.json` / `bun.lock`. **Your personal files and `user/` content are not sent.** | Every time you install dependencies. |
| `bun run seed web fetch <url>` / `web scrape <url> --selector …` / `web bulk <file>` (ADVANCED) | The URL you name, and each URL in a bulk file, **fetched directly — not through Jina**. With `--browser`, a local Chromium (through Playwright) loads the URL instead; it follows redirects itself, without the per-hop address check below. With `--summarize` on `fetch` or `bulk`, also an AI provider through the cascade below. | A plain `GET` with the user agent `Digital-Seed/0.2`. `web fetch` and `web bulk` may make two requests per URL: first one asking for `text/markdown`, then, if that request fails or returns an error status, an ordinary page request. `web scrape` makes one plain `GET`. With the plain requests, redirects are followed after each hop is checked against loopback, private and metadata addresses. The URL itself is visible to that site; your `user/` files, prompts and local notes are **not** sent unless you put them into the URL yourself. With `--summarize`, the **fetched page content** is included in the model prompt (up to 30,000 characters for `fetch`; up to 15,000 characters of each URL for `bulk`, one request per URL); treat that page text as data sent to your AI provider. | Only when you explicitly run `bun run seed web ...`; the AI step only with `--summarize` (in `bulk`, `--download` or `--drive` take precedence and nothing is summarized). The 15-minute beginner path does not run these commands. |
| `bun run seed web research "<query>"` (ADVANCED) | `https://r.jina.ai/https://www.google.com/search?q=…`, then an AI provider through the cascade below | Your query, URL-encoded into a Google search that Jina fetches; then **your query and the returned search results** (up to 25,000 characters) are sent to the AI provider cascade for the summary. | **Every run** of `web research`, with no flag and no extra confirmation. |
| `bun run seed ask "<task>" --run` / `bun run seed chat` (OPT-IN) | Exactly one AI provider, resolved before sending (an installed `claude`, `openai` or `gemini` CLI, else the Anthropic, OpenAI or Google API for a key in `.env`); no fallback to a second vendor | Your question **plus the full text of your `user/*.md` context files**, sent verbatim so the model can answer as you. `ask --run` shows a banner before sending and a receipt after; `chat` shows the banner once at session start and **resends the context files plus the conversation so far on every turn**. Requires a one-time typed `yes`; `seed ask "<task>" --run --dry-run` prints the exact payload for your task, and `seed chat --dry-run` prints an example first-turn payload with a placeholder question (nothing is sent in either case); revoke with `seed ask --revoke-consent`. Your API key stays in `.env` and is never sent in the prompt. | Only when you run `seed ask --run` or `seed chat`, after you opt in. |
| `bun run seed digest --deliver` (OPT-IN) | The Telegram and email webhook URLs you put in `config/digest.yaml` (`delivery.telegram.webhookUrl`, `delivery.email.webhookUrl`, each also needs `enabled: true`) | The **full digest text** (Telegram: `{ text }`; email: recipient address, subject, text and HTML body). | Only with `--deliver`. The delivery POST is a plain `fetch`, so it follows HTTP redirects from the webhook URL. `seed digest --save` and the scheduled digest job write the local file only and send nothing; if targets are configured they print a reminder that nothing was sent. |
| `bun run seed deck <template> --fill --topic "<topic>"` / `bun run seed excel <template> --fill --topic "<topic>"` (OPT-IN) | An AI provider through the cascade below | A generated prompt built from the topic you type and the template layout; with `--web`, also up to 3,000 characters of the web search result described in the next row. Your `user/` files are **not** included. | Only when you pass `--fill` together with `--topic`. |
| `--web` on `seed deck` / `seed excel` (OPT-IN) | `https://r.jina.ai/https://www.google.com/search?q=…` | Your topic text, URL-encoded into a Google search query that Jina fetches. | Only with `--web` and a `--topic`. |
| `bun run seed deck <template> --format google-slides` | Google Drive (via the `gog` CLI, if installed) | The generated `.pptx` file. | Only with `--format google-slides` when `gog` is installed. |
| `bun run seed web bulk <file> --download` / `--drive` (ADVANCED) | Every URL listed in your file; with `--drive`, also Google Drive via `gog` | The download requests; with `--drive`, the files are first downloaded from those URLs, exactly as without `--drive`, and then uploaded. | Only when you run `web bulk` with those flags. |
| `bun run seed learn <owner/repo>` (OPT-IN) | `https://api.github.com` | The repository name, and your GitHub token in an `Authorization` header if you pass `--token`. | Only when you run `seed learn`. |
| Cloud RAG embeddings — `bun run seed index` / `bun run embed` **with `RAG_EMBED_CLOUD=1`** (OPT-IN) | OpenAI embeddings API (`https://api.openai.com/v1/embeddings`) | The **full text of the files you index** (`user/`, `patterns/`, `docs/`, and any folder you add). | **Only when you explicitly opt in** by setting `RAG_EMBED_CLOUD=1`. The default provider is **local** (Ollama) and nothing leaves your machine. |
| `bun run seed drive upload <file>` / `drive download <url> --drive` / `drive bulk <file> --drive` / `drive publish-data-room` (MAINTAINER) | Google Drive (via the `gog` CLI) | `drive upload` uploads exactly the path you name and does **not** check where it lives: a file under `user/` is accepted and uploaded if you name it. `download --drive` and `bulk --drive` first download from the source URLs you name, exactly as without `--drive`, and then upload the files they just downloaded; `publish-data-room` uploads the public data-room materials. Requires an authenticated `gog` account you set up yourself. | Only when you explicitly run a Drive command. |
| `bun run seed update` | The Digital Seed GitHub repo | `git pull` for repo updates. | Only when you run the update command. |
| `bun run seed collab sync` (OPT-IN) | The git remote you confirmed for this branch (push), and the branch's configured upstream (pull) | If `collab/` has changes: they are committed (`collab: sync`) and pushed with `git push <remote> HEAD`, which sends the **current branch together with the new commit**, so every commit already on that branch goes too, not only `collab/`. Then `git pull --rebase` fetches from the upstream. Re-indexing `collab/` afterwards is local unless you set `RAG_EMBED_CLOUD=1`. | The push happens only after you confirm that exact remote URL (typed `yes`, or `--confirm-remote <url>`), recorded in `data/collab-sync-remotes.json`; later syncs to the same URL do not ask again. The pull runs on every `collab sync`. |

**The provider cascade (deck, excel, `web --summarize`).** These commands call `aiCall`, which tries, in order: the `claude` CLI, the `openai` CLI, the `gemini` CLI, then the Anthropic, OpenAI and Google HTTP APIs, for whatever is installed or keyed. If one fails or returns nothing, the **same prompt is sent to the next one**, so a single run can reach more than one vendor. `ask --run` and `chat` do not cascade; they send to the single provider shown in their banner.

A first-time user on the canonical 15-minute path (`bun install` → `seed onboard` → editing `user/*.md` → `seed first-prompt` → optional `seed index` / `seed search` / `seed recipe list`) does not exercise the Jina, Drive, or update endpoints.

If you want Digital Seed to be fully offline after install, avoid running the `web`, `drive`, and `update` commands — none of them are part of the beginner path. To audit what `bun install` actually pulls, read `package.json` and `bun.lock`.

## What may leave your machine

Content can leave your machine in these situations:

1. **You paste context into an AI chat.** If you copy the first prompt or snippets from `user/` into Claude, ChatGPT, Gemini, Cursor, Windsurf, OpenClaw, or another agent, that provider receives what you paste.
2. **An AI agent reads files for a task.** Terminal-capable agents may include selected file contents in model prompts. Which files are sent depends on the agent, model provider, settings, and task.
3. **You enable optional integrations.** Recipes for Drive, email, calendars, chat, web search, or other services may connect to external APIs that can read or write the data you authorize.
   - When you run `seed ask --run` or `seed chat`, Digital Seed **itself** sends your question **and the full text of your `user/*.md` context files** to your configured AI provider so it can answer as you. This is opt-in (a one-time typed `yes`, bound to that provider), shown before sending (`chat` shows it once at session start and resends the context files plus the conversation so far on every turn), previewable with `seed ask --run --dry-run` or `seed chat --dry-run`, and revocable with `seed ask --revoke-consent`. It is the one place the kit itself calls out to a model — `seed whoami` shows its current on/off state.
   - When you run `web fetch --summarize` (or `web bulk --summarize`), the **fetched page content** is put into your AI model's prompt — i.e. sent to your AI provider — so it can summarize it. `web research` always sends your query and the search results to an AI provider, with no flag needed.
   - RAG indexing (`seed index` / `bun run embed`) uses **local** embeddings (Ollama) by default and keeps file contents on your machine. It only uploads file text to **OpenAI** if you **explicitly opt in** by setting `RAG_EMBED_CLOUD=1`.
4. **You run maintainer publishing commands.** Commands such as `bun run seed drive publish-data-room` intentionally upload selected public docs/assets to Google Drive.
5. **You add third-party MCP servers or tools.** MCP servers run as **ordinary local processes** (not sandboxed). They can read the same filesystem your shell can read and make any network call your machine can make — Digital Seed does not restrict either. Treat each MCP server as you would any other binary on your machine.

Digital Seed cannot control the privacy practices of model providers, editors, shells, MCP servers, or APIs you connect. Treat each external tool as its own trust decision.

## What should stay local

Do not commit or publish:

- `.env` files, API keys, OAuth tokens, cookies, private credentials,
- real personal notes in `user/`, `data/`, or `logs/`,
- private calendars, messages, emails, contacts, financial data, or health data,
- real names/details in examples unless you have permission and intend them to be public.

The repo ignores common private paths, and `bun run seed privacy-scan` catches common leaks, but no scanner is perfect. Review public changes manually.

## Data boundary by area

- **Context templates (`user/`)** — local by default; may be sent to your AI provider if your agent reads or pastes them.
- **Local index/search (`bun run seed index`, `seed search`)** — local starter retrieval that stays on your machine **by default** (local Ollama embeddings). If you set `RAG_EMBED_CLOUD=1`, the text of everything you index is sent to OpenAI for embedding — only enable that if you accept it. Do not index folders you are not comfortable exposing to your chosen agent (or, with cloud embeddings, to OpenAI).
- **Recipes and integrations** — opt-in; each recipe should say what it can read/write and what credentials it needs.
- **Drive data room publishing** — maintainer-only; intentionally uploads curated public materials, never your private `user/` folder.
- **Health, visual QA, link checks, release checks** — local checks; CI runs on the public repo contents, not your ignored private files.

## Safe usage checklist

Before using Digital Seed with real personal context:

- Use fictional or minimal data until the flow is useful.
- Read your AI agent/provider privacy settings.
- Keep secrets in `.env`, never in Markdown docs.
- Run `bun run seed privacy-scan` before committing.
- Review `git status --short` and `git diff --staged` before pushing.
- Prefer drafts and confirmations for anything that sends, uploads, deletes, or publishes.

## If you are contributing

Privacy-sensitive PRs should answer:

- Does this command read private local files?
- Does it send anything to an external service?
- Does it write, upload, delete, email, or message anything?
- Is the behavior opt-in and clearly documented?
- Can a beginner safely ignore it during the first 15 minutes?

When in doubt, make the local/read-only path the default and put external writes behind explicit commands.
