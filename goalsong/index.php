<?php
/**
 * Goal Song Clipper — page
 *
 * Self-contained so it runs on its own for local testing. To drop it into
 * PoncePuck, keep the <div class="goalsong"> … </div> module block and replace
 * the STANDALONE WRAPPER below (doctype/head) with the site's normal layout /
 * header include. The module only depends on the shared CSS tokens
 * (--bg, --card, --accent …) and falls back to identical values without them.
 */
declare(strict_types=1);

$cssVer = @filemtime(__DIR__ . '/goalsong.css') ?: '1';
$jsVer  = @filemtime(__DIR__ . '/goalsong.js') ?: '1';
?>
<!-- ============================ STANDALONE WRAPPER ============================ -->
<!doctype html>
<html lang="en" data-theme="default">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Goal Song Clipper</title>
  <meta name="description" content="Clip a 10–15 second goal song from any YouTube video.">
  <link rel="icon" href="/data/PPHL.png">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800&display=swap" rel="stylesheet">
  <!-- Site design system. 404s harmlessly when running this folder on its own. -->
  <link rel="stylesheet" href="/motd/motd.css">
  <link rel="stylesheet" href="goalsong.css?v=<?= htmlspecialchars((string) $cssVer) ?>">
</head>
<body class="gs-standalone">

  <main class="gs-sa-main">
    <!-- ============================ MODULE ============================ -->
    <div class="goalsong" id="goalsong">
      <div class="gs-card">

        <header class="gs-head">
          <h2 class="gs-title">Goal Song Clipper</h2>
          <p class="gs-sub">Paste a YouTube link, pick your moment, and download a 10–15&nbsp;second clip.</p>
        </header>

        <!-- Step 1 — load a track -->
        <form class="gs-loader" id="gsForm" novalidate>
          <div class="gs-input-row">
            <input class="gs-input" id="gsUrl" type="url" inputmode="url"
                   autocomplete="off" spellcheck="false"
                   placeholder="https://www.youtube.com/watch?v=…"
                   aria-label="YouTube link">
            <button class="gs-btn gs-btn-primary" id="gsLoadBtn" type="submit">
              <span class="gs-load-label">Load audio</span>
              <span class="gs-spinner" aria-hidden="true"></span>
            </button>
          </div>
          <p class="gs-hint">Audio is fetched once to let you trim it, then deleted from the server. Nothing is stored.</p>
        </form>

        <!-- Status / errors -->
        <div class="gs-status" id="gsStatus" role="status" aria-live="polite" hidden></div>

        <!-- Step 2 — editor -->
        <section class="gs-editor" id="gsEditor" hidden>
          <div class="gs-track" id="gsTrack" title=""></div>

          <div class="gs-wave-wrap" id="gsWaveWrap">
            <canvas class="gs-wave" id="gsWave"></canvas>
            <div class="gs-region" id="gsRegion" tabindex="0" role="slider"
                 aria-label="Clip selection" aria-valuemin="0" aria-valuenow="0" aria-valuemax="0">
              <div class="gs-handle gs-handle-l" data-edge="l" aria-hidden="true"></div>
              <div class="gs-handle gs-handle-r" data-edge="r" aria-hidden="true"></div>
            </div>
            <!-- Static cue marker (gold): where playback starts. Stays put. -->
            <div class="gs-playhead" id="gsPlayhead">
              <span class="gs-playhead-grip" data-playhead="1" title="Drag to set the play position" aria-hidden="true"></span>
            </div>
            <!-- Live progress marker: moves while the track plays. -->
            <div class="gs-progress" id="gsProgress" aria-hidden="true"></div>
          </div>

          <p class="gs-kbd-hint">
            Click the waveform to place the <span class="gs-kbd-mark">gold marker</span>, then nudge it with
            <kbd>←</kbd> <kbd>→</kbd> — hold <kbd>Shift</kbd> for larger steps.
          </p>

          <div class="gs-transport">
            <button class="gs-btn gs-btn-icon" id="gsPlay" type="button" aria-label="Play selection">
              <span class="gs-icon-play">▶</span><span class="gs-icon-pause" hidden>❚❚</span>
              <span class="gs-play-text">Play selection</span>
            </button>
            <button class="gs-btn gs-btn-quiet gs-btn-full" id="gsPlayAll" type="button" aria-pressed="false">
              <span class="gs-full-text">Preview full track</span>
              <span class="gs-full-icon gs-full-play" aria-hidden="true">▶</span>
              <span class="gs-full-icon gs-full-pause" aria-hidden="true">❚❚</span>
            </button>
            <span class="gs-time" id="gsTime">0:00 / 0:00</span>
            <label class="gs-check gs-loop">
              <input type="checkbox" id="gsLoop" checked> Loop selection
            </label>
          </div>

          <div class="gs-controls">
            <label class="gs-num">
              <span>Start</span>
              <input id="gsStart" type="number" min="0" step="0.05" inputmode="decimal">
              <em>s</em>
            </label>
            <label class="gs-num">
              <span>Length</span>
              <input id="gsLen" type="number" min="0.5" step="0.05" inputmode="decimal">
              <em>s</em>
            </label>
            <span class="gs-len-badge" id="gsLenBadge" aria-hidden="true">0.0s</span>
          </div>

          <div class="gs-export">
            <div class="gs-opts">
              <label class="gs-check"><input type="checkbox" id="gsFade" checked> Fade in/out</label>
              <label class="gs-check"><input type="checkbox" id="gsNorm"> Normalize</label>
              <div class="gs-fmt" role="group" aria-label="Export format">
                <button class="gs-seg is-active" id="gsFmtMp3" type="button" data-fmt="mp3">MP3</button>
                <button class="gs-seg" id="gsFmtWav" type="button" data-fmt="wav">WAV</button>
              </div>
            </div>
            <div class="gs-save">
              <label class="gs-check" title="When off, you choose where to save and can rename the file (Chrome &amp; Edge).">
                <input type="checkbox" id="gsUseTitle" checked> Use video title as filename
              </label>
              <button class="gs-btn gs-btn-primary" id="gsExport" type="button">
                <span class="gs-export-label">Download clip</span>
                <span class="gs-spinner" aria-hidden="true"></span>
              </button>
            </div>
          </div>
        </section>

      </div>
    </div>
    <!-- ========================== /MODULE ========================== -->

    <footer class="gs-foot">
      <span class="gs-api" id="gsApi"
            title="RapidAPI monthly quota. Updates each time you load a track from this browser.">
        <span class="gs-api-dot" aria-hidden="true"></span>
        <span class="gs-api-text">API&nbsp;requests this month: <strong id="gsApiUsed">—</strong> / <span id="gsApiLimit">300</span></span>
        <em class="gs-api-rem" id="gsApiRem"></em>
      </span>
    </footer>
  </main>

  <script src="vendor/lame.min.js"></script>
  <script src="goalsong.js?v=<?= htmlspecialchars((string) $jsVer) ?>"></script>
</body>
</html>
<!-- ========================== /STANDALONE WRAPPER ========================== -->
