# goal_song_clipper

Workspace for the **Goal Song Clipper**, a self-contained PoncePuck module that
clips a 10–15 second goal song from a YouTube link.

## Layout

| Path | What it is |
|---|---|
| **`goalsong/`** | **The deliverable.** The module to submit to PoncePuck. See [`goalsong/README.md`](goalsong/README.md). |
| `.dev/` | Local testing only: a Node harness that mocks extraction, unit tests, a test track. |
| `.tools/` | Portable `php/` and `yt-dlp.exe` for local testing (not part of the module). |
| `.claude/launch.json` | Dev-server config for the preview tooling. |

## Quick start

```sh
# Full stack (PHP + yt-dlp). yt-dlp.exe + portable php are already in .tools/
$env:GOALSONG_YTDLP = "$PWD\.tools\yt-dlp.exe"          # PowerShell
.\.tools\php\php.exe -S 127.0.0.1:8088 -t goalsong       # → http://127.0.0.1:8088/

# Or just the UI, no PHP/yt-dlp needed:
node .dev/dev-server.js                                  # → http://localhost:8787
```

Only the `goalsong/` folder gets submitted; everything else here is scaffolding.
