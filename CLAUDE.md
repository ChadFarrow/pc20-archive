# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

`pc20-feed` builds a back-catalog Podcasting 2.0 RSS feed for episodes 1–100 of the *Podcasting 2.0* podcast (Adam Curry & Dave Jones). Audio is hosted by Adam at `files.curry.com` (until November 2026 `mp3s.nashownotes.com`, which redirects); item metadata (titles, pubDates, show notes) is reconstructed from Wayback Machine snapshots of the original `pc20rss.xml`; chapter JSONs that were once served by now-defunct Hypercatcher infrastructure are rehosted from Wayback captures.

Output is `pc20-archive.xml`, served via GitHub Pages at **`https://chadfarrow.github.io/pc20-archive/pc20-archive.xml`**. The repo remote is `ChadFarrow/pc20-archive`; pushing to `main` deploys.

The active PC20 feed (eps 68+) lives at `https://feeds.podcastindex.org/pc20.xml` — this archive complements it for eps 1–67 and re-emits eps 68–100 with working chapter URLs.

## Running

```bash
# Full regenerate (network-heavy: scrapes nashownotes, Wayback CDX, snapshots, HEAD checks)
MIN_EP=1 MAX_EP=100 MAX_SNAPS=100 VERIFY_LENGTH=1 npx tsx pc20-archive-feed.ts pc20-archive.xml

# Inject/refresh <podcast:chapters> tags only — preserves backfilled metadata
npx tsx patch-chapters.ts pc20-archive.xml

# Re-pull chapter JSONs from Wayback (smart-skip on existing files)
npx tsx fetch-archived-chapters.ts
```

`npm run build` is wired to `tsx pc20-archive-feed.ts pc20-archive.xml` with defaults (`MIN_EP=1 MAX_EP=67`).

Env vars accepted by `pc20-archive-feed.ts`: `MIN_EP`, `MAX_EP`, `MAX_SNAPS`, `VERIFY_LENGTH`, `DUMP_FILES`, `DOWNLOAD_DIR`, `DOWNLOAD_ALL`.

## Files

- **`pc20-archive-feed.ts`** — builder. ~470 lines, no abstractions worth chasing. Five-stage pipeline (see below). Channel-level constants live at the top: `FEED_URL`, `ART_URL`, `REHOST_BASE`, `REHOST_DIR`, `VALUE_RECIPIENTS`, `FUNDING_URL`, `FUNDING_LABEL`.
- **`fetch-archived-chapters.ts`** — one-shot. Hits Wayback CDX for `chapters.hypercatcher.com/` and `studio.hypercatcher.com/chapters/podcast/` PC20 captures, downloads each archived JSON via the `id_/` Wayback URL form (unrewritten content), writes to `chapters/PC20-{N}-Chapters.json` and mirrors to `/Volumes/pc20-archive/`. 6 s pacing, 30 s timeout, retries on connect timeouts / 429s.
- **`user-agent.mjs`** — the one `User-Agent` every request sends: `pc20-archive/<package.json version> (+https://chadfarrow.github.io/pc20-archive/)`. Plain Node, no dependencies (launchd imports it through `sync-nas.mjs`); it reads `package.json` next to itself, not from the working directory. Bump `version` in `package.json` to change it. Every script and the builder import it; do not add a second string.
- **`sync-nas.mjs`** — mirrors every `PC20-*` file on `files.curry.com` to the NAS share. Run by a launchd agent. See "NAS mirror".
- **`remote-index.mjs`** — lists those files for `sync-nas.mjs`, the builder and `transcribe.mjs`: the index URL, the parser, the time zone and the error text. Tests: `npm test` (`test/`, with trimmed copies of both hosts' pages).
- **`patch-chapters.ts`** — surgical XML injector. Walks `<item>` blocks in `pc20-archive.xml`, finds each `<itunes:episode>N</itunes:episode>`, and if `chapters/PC20-N-Chapters.json` exists locally without an existing `<podcast:chapters>` tag, inserts one pointing at the GitHub Pages mirror. Use whenever Wayback is rate-limited and a full regen would lose backfilled metadata.
- **`transcribe.mjs`** — makes `captions/PC20-{N}-Captions.srt` for an episode whose server transcript is unusable: whisper.cpp large-v3-turbo with Silero VAD on the server's MP3, then its segments regrouped into two-line cues. ~15× real time on the M4. `--rebuild` rewrites the SRTs from the whisper JSON in `WORK_DIR` without transcribing again; `--nas` copies `captions/` to the share. See `captions/README.md`.
- **`patch-transcripts.ts`** — the transcript twin of `patch-chapters.ts`: points each item's `<podcast:transcript rel="captions">` at `captions/` on Pages when a local file exists (redirects an existing tag or adds one). Never reverts.
- **`captions/`** — 14 machine transcripts (eps 10, 22, 46, 50, 51, 86, 204, 222, 226, 228, 244, 248, 249, 256): the server has a "Transcript is Processing" placeholder, a byte-identical copy of another episode's transcript (50 = 51, 248 = 249), or nothing. Served by Pages at `chadfarrow.github.io/pc20-archive/captions/`. Also copied to the NAS in place of the server's files.
- **`chapters/`** — repo-tracked chapter JSONs (80 files: eps 12, 23, 68–145). Served by Pages at `chadfarrow.github.io/pc20-archive/chapters/PC20-{N}-Chapters.json`. Also mirrored to NAS.
- **`pc20-archive.xml`** — generated output. Currently covers eps 1–100. **Edit by patching, not regenerating** unless you know Wayback is healthy (see Gotchas).
- **`cover.jpg`** — 3000×3000 channel artwork, served at `chadfarrow.github.io/pc20-archive/cover.jpg`.

## Build pipeline (`pc20-archive-feed.ts`)

1. **`scrapeIndex()`** — Takes the files of the `files.curry.com` index from `listRemote()` (`remote-index.mjs`) and classifies every `PC20-*` file (`audio` / `transcript` / `captions` / `chapters` / `other`). `.mp3` filenames encode pubDate (`PC20-{NN}-YYYY-MM-DD-*.mp3`).
2. **`bundle()`** + **`rehostedChapters()`** — Group files by episode. Then read `chapters/` and synthesize `Pc20File` entries pointing at the GitHub Pages mirror; these merge into each bundle's `chapters[]`. Chapters on the file server win over rehosted ones because they have `mtime` (rehosted entries don't). **`rehostedCaptions()`** does the same for `captions/`, but the other way round: a local caption file replaces the server's captions for that episode, because it only exists where the server's are unusable.
3. **`buildMetaMap()`** — Fetches up to `MAX_SNAPS` Wayback snapshots of `mp3s.nashownotes.com/pc20rss.xml` via CDX. For each snapshot, parses `<item>`s with `fast-xml-parser` (`isArray: (n) => n === "item"`) and indexes them by the mp3 filename. **First snapshot wins** — earlier snapshots take precedence over later ones for title/pubDate/showNotes. The CDX endpoint can rate-limit; `parseSnapshot` swallows individual snapshot failures silently, but `listSnapshots` does not.
4. **`fillLengths()`** — Optional. `HEAD` every audio URL to populate `length=""` on enclosures. Concurrency 6.
5. **`buildFeed()`** — Emits RSS 2.0 + `itunes:` + `podcast:` + `content:` namespaces. Channel header includes `<podcast:value>` (from `VALUE_RECIPIENTS`), `<podcast:funding>`, `<podcast:guid>`, `<podcast:medium>`, `<podcast:remoteItem>` (pointing at the canonical PC20 feed). Each `<item>` carries `<podcast:transcript>` and optional `<podcast:chapters>`.

## Chapter recovery — what's recoverable, what isn't

| Source | Episodes | Status |
|---|---|---|
| `files.curry.com/` (live)                 | ep 11, ep 260                | 200 ✓ |
| Wayback `studio.hypercatcher.com/chapters/podcast/` | eps 12, 23                   | rehosted to repo + NAS |
| Wayback `chapters.hypercatcher.com/`      | eps 68–145                   | rehosted to repo + NAS |
| Active feed bare-IP `http://34.117.70.159/` | eps 68–~141 (URLs only)      | host dead; **do not emit** |
| Active feed `reflex.livewire.io`          | eps ~173–260 (proxy URLs)    | live but pure passthrough, no cache |

Eps **1–10, 13–22, 24–67** have no recoverable chapter JSONs anywhere on the public web. The pre-Hypercatcher era simply isn't archived. Filling that gap requires contacting Dreb Scott (`drebscott@getalby.com`, credited as the chapters author in the active feed's value split).

When emitting chapter URLs, the only acceptable hosts are `files.curry.com` (live; `mp3s.nashownotes.com` redirects to it) and `chadfarrow.github.io` (rehosted). Never emit Wayback URLs containing dead upstreams (`34.117.70.159`, `studio.hypercatcher.com`, `chapters.hypercatcher.com`) — they 404 or refuse to connect.

## Value-4-Value

`<podcast:value>` is **channel-level only** in this feed (applies to every `<item>` unless overridden). The recipient list is encoded as `VALUE_RECIPIENTS` in `pc20-archive-feed.ts` and copied verbatim from the active feed's channel-level block. `split` is **proportional shares, not percent** — the 7 recipients sum to 110 (92+5+5+1+1+1+5).

Spec: https://podcasting2.org/docs/podcast-namespace/tags/value and `/tags/value-recipient`.

Skipped intentionally:
- Per-item `<podcast:value>` — Wayback shows the early-era feed had **zero** item-level value blocks; reconstruction would be guesswork against possibly-dead wallets.
- `<podcast:locked>` — that tag is for the canonical feed owner, not a community archive.
- `<podcast:complete>` — could be `yes` if you consider 1–100 frozen, but it's a separate decision.

## NAS mirror

The NAS share `//192.168.0.81/pc20-archive` mounts at `/Volumes/pc20-archive` (not under `/Volumes/NAS`). It holds every `PC20-*` file from the show's server (`files.curry.com`, before that `mp3s.nashownotes.com`) — all episodes, not just 1–100.

**It is Chad's personal backup of files that live on the internet, not a source for anything public.** The local tools `pc20-clips` and `pc20-timeline` (clip cutting and its private draft) read it. `pc20-wiki` does not: it copied captions from the share until 2026-09-26, and that was removed so the backup's state can never shape the public site. Don't make a public build or deploy depend on this share; fetch from the internet instead.

**`sync-nas.mjs` keeps it current.** It fetches any `PC20-*` file that is missing from the share, or whose autoindex date is newer than the local mtime, then sets the local mtime to that date. It never deletes. Downloads go to a hidden `.<name>.sync-tmp` and are renamed only after the byte count matches `Content-Length`. Plain Node, no dependencies, so launchd can run it without `npm install`. `--dry-run` lists what it would fetch.

It runs from the launchd agent `com.chadfarrow.pc20-nas-sync` — Fridays at 22:00 local time, after the week's episode is out (the show lands 19:11–21:04 UTC on Fridays). `scripts/install-agent.sh` renders `launchd/*.plist.template` into `~/Library/LaunchAgents` (`--check` diffs it). Install with `NAS_SMB_URL=smb://<user>@192.168.0.81/pc20-archive ./scripts/install-agent.sh`; a later reinstall keeps the installed URL. The user name stays in the generated plist, out of this public repo. Log: `~/Library/Logs/pc20-nas-sync.log`.

**It mounts the share itself.** The agent ran on 2026-10-03, 10-17 and 10-24 while the share was not mounted, logged "not a mounted share — nothing to do" and fetched nothing. Since 2026-10-29, when the share is not mounted and `NAS_SMB_URL` is set, `ensureMounted()` runs `osascript -e 'mount volume "<url>"'` (60 s timeout) and checks again. `mount volume` goes through NetFS, which can create the mount point in the root-owned `/Volumes` and takes the password from the login Keychain; `mount_smbfs` can do neither. A failed mount exits 1. Without `NAS_SMB_URL` the old behavior stays: one log line, exit 0.

The share had one bulk copy on 2026-05-12 (eps 1–259) and nothing after it until this agent. Before that, nothing kept it current. Two odd names are the server's own, mirrored as-is: `PC20-2025-06-06-Final.mp3` (no episode number) and `PC20-87-2024-08-02-Final.mp3.filepart` (an incomplete upload).

Fourteen `PC20-{N}-Captions.srt` files on the share are **not** the server's: `node transcribe.mjs --nas` wrote the `captions/` transcripts over the server's placeholders and duplicates (and added eps 10 and 244), so `pc20-clips`, which reads the share's captions first, gets a real transcript. Their mtime is the copy date, which is newer than the server's date for the file, so `sync-nas.mjs` leaves them alone — until the server posts a newer file, which then wins. That is the intended outcome: a real transcript from the show replaces a machine one.

Both `sync-nas.mjs` and `fetch-archived-chapters.ts` refuse to write when the share is not mounted (after `sync-nas.mjs` has tried to mount it). `sync-nas.mjs` also checks that `/Volumes/pc20-archive` is on a different device from `/Volumes`, so a stale local directory there cannot fill the Mac's disk. `fetch-archived-chapters.ts` only checks `existsSync`.

## Deploying

GitHub Pages serves `main`. Push → ~60–90 s rebuild → live at `chadfarrow.github.io/pc20-archive/`. Validate end-to-end with:

```bash
curl -s https://chadfarrow.github.io/pc20-archive/pc20-archive.xml | grep -cE "podcast:(chapters|value|funding)"
```

## Gotchas

- **The PC20 files moved to `files.curry.com` in November 2026.** `mp3s.nashownotes.com` now lists only No Agenda files, in a new layout, and answers 302 to the new host for each `PC20-*` file (checked with ep 278 on 2026-12-22). So the sync failed from 2026-11-28 to 12-19. The User-Agent change of 11-27 was not the cause: curl's default name got the same bytes. The enclosure URLs in the feed still work through the redirect (ep 50, same day). The published `pc20-archive.xml` keeps the old URLs on purpose; a new build emits the new host. `FEED_URL` stays on the old host: it names the Wayback snapshots and the `<podcast:remoteItem>`.
- **The dates in the `files.curry.com` index are European local time, not UTC** (the old index was UTC). Read as UTC, 57 unchanged files on the NAS look out of date and are fetched again. `serverTime()` converts them.
- **Full regenerate + Wayback rate-limit = title regression.** Commit `91bc19e` hand-backfilled titles/pubDates/show notes for eps 78–100; a from-scratch build with rate-limited snapshot fetches drops those items back to placeholder `<title>Episode N</title>`. **Prefer `patch-chapters.ts` for chapter-only updates.** If you must regenerate, watch the `[2/4]` line — it should say `collected metadata for 100 items`. Anything less means metadata was lost and you should not commit the result.
- **`feeds.podcastindex.org` rejects `curl`'s default name** with HTTP 403 (`curl/8.7.1`, 2026-11-27). It accepts `USER_AGENT` from `user-agent.mjs` (200 the same day), so send that, not a browser string.
- **Wayback CDX has no built-in pacing.** Heavy parallel use (e.g. running `fetch-archived-chapters.ts` followed immediately by a full build) trips a 429 that takes ~5 minutes to clear. The CDX endpoint returns HTML during rate-limit, which `listSnapshots` will then `JSON.parse` and crash on.
- **"First snapshot wins" in `buildMetaMap`.** A later snapshot's richer metadata (e.g. an added chapters URL) is ignored if the same mp3 filename appeared in an earlier snapshot. Pre-existing behavior; flag if you ever need to change it.
- **`<podcast:guid>` is hardcoded** as `pc20-archive-${range.min}-${range.max}`. Changing `MIN_EP`/`MAX_EP` changes the GUID, which apps treat as a different podcast. Don't randomize the range without intent.
- **GitHub Pages is case-sensitive** even on macOS hosts — `PC20-68-Chapters.json` ≠ `PC20-68-chapters.json`. The downloader and the builder both expect the capital-C form (`PC20-{N}-Chapters.json`).
