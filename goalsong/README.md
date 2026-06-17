# Goal Song Clipper

A self-contained PoncePuck module that turns a YouTube link into a 10–15 second
goal-song clip. Paste a link → the server extracts the audio once → the user
picks a region on a waveform and plays/loops it → the clip is trimmed and
encoded **in the browser** and downloaded as MP3 (or WAV).

The server's only job is to extract the audio to a temp folder and stream it
back; that folder is **deleted before the request ends**. Nothing audio-related
is ever persisted on disk.

---

## Requirements

| Dependency | Why | Notes |
|---|---|---|
| **PHP 8.0+** | serves the page + extraction endpoint | needs `proc_open` enabled (it is, by default) |
| **yt-dlp** | pulls the audio stream from YouTube | a single binary — keep it updated |
| **ffmpeg** (+ ffprobe) | yt-dlp uses it to produce mp3 | must be on `PATH`, or set `GOALSONG_FFMPEG` |

The browser side has **no build step** and vendored, zero-config dependencies.

---

## Files

```
goalsong/
├── index.php        Page markup. Standalone wrapper + the reusable module block.
├── extract.php      POST endpoint: validates URL → yt-dlp → streams mp3 → deletes temp.
├── config.php       Binary paths, limits, temp dir (all env-overridable).
├── lib.php          URL validation, timed process runner, temp cleanup, throttle.
├── goalsong.css     Styles, driven by PoncePuck's CSS tokens (follows the site theme).
├── goalsong.js      Waveform, region selection, playback, client-side trim + export.
├── vendor/
│   └── lame.min.js  MP3 encoder (lamejs). WAV export needs no dependency.
└── README.md
```

---

## Try it locally

**Option A — PHP (the real thing).** From this folder's parent:

```sh
# point at your yt-dlp if it isn't on PATH
GOALSONG_YTDLP=/path/to/yt-dlp php -S 127.0.0.1:8088 -t goalsong
# open http://127.0.0.1:8088/
```

On Windows (PowerShell):

```powershell
$env:GOALSONG_YTDLP = "C:\path\to\yt-dlp.exe"
php -S 127.0.0.1:8088 -t goalsong
```

**Option B — UI only, no PHP/yt-dlp.** A Node harness in `../.dev` mocks the
extraction with a local test track, so you can work on the interface alone:

```sh
node .dev/dev-server.js   # → http://localhost:8787
```

---

## Integrate into PoncePuck

1. **Drop the folder in** at the web root so it serves from `/goalsong/`
   (matching `/motd/`, `/stats/`, …).

2. **Swap in the site header.** `index.php` is split by two comment banners:

   ```
   <!-- ===== STANDALONE WRAPPER ===== -->   ← replace this …
       <!-- ===== MODULE ===== -->
       <div class="goalsong"> … </div>        ← … but keep this block
       <!-- ===== /MODULE ===== -->
   <!-- ===== /STANDALONE WRAPPER ===== -->
   ```

   Replace the standalone `<!doctype>`/`<head>`/header (and the closing
   `</body></html>`) with the normal PoncePuck layout / `header.php` include.
   Keep the `<div class="goalsong"> … </div>` block, the `goalsong.css` link,
   and the two `<script>` tags. The module only relies on the shared CSS tokens
   (`--bg`, `--card`, `--accent`, …), so it inherits the site theme — including
   light mode — automatically.

3. **Make sure the server has** `yt-dlp` and `ffmpeg`, and that PHP's
   `proc_open` isn't disabled.

4. **Add a nav link** (e.g. under *Help* or *League*) pointing to `/goalsong/`.

---

## Configuration

Every setting in `config.php` can be overridden with an environment variable —
no need to edit the file:

| Env var | Default | Purpose |
|---|---|---|
| `GOALSONG_YTDLP` | `yt-dlp` | path to the yt-dlp binary |
| `GOALSONG_FFMPEG` | `ffmpeg` | path to ffmpeg (bare name = found on `PATH`) |
| `GOALSONG_TMP` | system temp `/goalsong` | scratch dir (auto-created, auto-cleaned) |
| `GOALSONG_MAX_DURATION` | `900` | reject videos longer than this many seconds |
| `GOALSONG_MAX_FILESIZE` | `30M` | yt-dlp download cap |
| `GOALSONG_TIMEOUT` | `120` | kill extraction after N seconds |
| `GOALSONG_QUALITY` | `2` | mp3 VBR quality (0 best … 9 worst) |
| `GOALSONG_MIN_INTERVAL` | `4` | min seconds between requests per session |
| `GOALSONG_MAX_PER_HOUR` | `40` | per-session hourly cap |
| `GOALSONG_ORPHAN_AGE` | `600` | sweep stray temp folders older than this |

**Clip length** lives at the top of `goalsong.js` (`MIN_LEN`, `MAX_LEN`,
`DEFAULT_LEN`). To force a strict 10–15s window, set `MIN_LEN = 10`.

---

## Security & privacy

- **No persistence.** Extracted audio goes to a unique temp folder that is
  deleted in a `finally`/shutdown hook before the response finishes; a sweep
  removes any orphans from killed requests. The trimming/encoding happens
  entirely client-side.
- **No shell, no injection.** Only a validated 11-char video id is accepted;
  it's rebuilt into a canonical `watch?v=` URL and passed to yt-dlp via an
  argument array (no shell) after `--`. Look-alike hosts (`youtube.com.evil.com`)
  and non-YouTube URLs are rejected.
- **SSRF-safe.** yt-dlp is only ever pointed at youtube.com / youtu.be.
- **Throttled** per session, with duration / filesize / timeout guards.

## Legal

yt-dlp downloads from YouTube; clips may contain copyrighted music. Use this for
audio you have the right to use, and confirm it fits YouTube's Terms and your
own jurisdiction before deploying publicly.
