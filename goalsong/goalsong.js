/* ==========================================================================
   Goal Song Clipper — frontend

   Flow: paste link → POST extract.php → decode the returned mp3 → draw a
   waveform → drag a selection (capped at MAX_LEN) → trim + encode in the
   browser → download. The server is touched exactly once (the extract call);
   everything after that is local, so nothing audio-related leaves the page.
   ========================================================================== */
(function () {
  'use strict';

  // ---- Tunables ----------------------------------------------------------
  var MIN_LEN     = 2.0;    // shortest selectable clip (s). Set to 10 to force the 10–15s window.
  var MAX_LEN     = 15.0;   // longest selectable clip (s) — the hard cap.
  var DEFAULT_LEN = 15.0;   // initial selection length (s).
  var FADE_SEC    = 0.012;  // fade in/out length to avoid clicks at the edges.
  var NORM_TARGET = 0.89;   // peak-normalize target (~ -1 dBFS).
  var MP3_KBPS    = 192;
  var EXPORT_SR   = 44100;  // decode/export sample rate (lamejs- & WAV-friendly).
  var SNAP_PX     = 8;      // selection start snaps to the playhead within this many px.

  var root = document.getElementById('goalsong');
  if (!root) { return; }

  // ---- DOM ---------------------------------------------------------------
  var $ = function (id) { return document.getElementById(id); };
  var form     = $('gsForm');
  var urlInput = $('gsUrl');
  var loadBtn  = $('gsLoadBtn');
  var statusEl = $('gsStatus');
  var editor   = $('gsEditor');
  var trackEl  = $('gsTrack');
  var waveWrap = $('gsWaveWrap');
  var canvas   = $('gsWave');
  var regionEl = $('gsRegion');
  var playhead = $('gsPlayhead');  // static gold cue marker
  var progress = $('gsProgress');  // live playback-position marker
  var playBtn  = $('gsPlay');
  var playAllBtn = $('gsPlayAll');
  var timeEl   = $('gsTime');
  var loopChk  = $('gsLoop');
  var startInp = $('gsStart');
  var lenInp   = $('gsLen');
  var lenBadge = $('gsLenBadge');
  var fadeChk  = $('gsFade');
  var normChk  = $('gsNorm');
  var fmtMp3   = $('gsFmtMp3');
  var fmtWav   = $('gsFmtWav');
  var useTitleChk = $('gsUseTitle');
  var exportBtn = $('gsExport');
  var apiEl     = $('gsApi');
  var apiUsedEl = $('gsApiUsed');
  var apiLimitEl = $('gsApiLimit');
  var apiRemEl  = $('gsApiRem');
  var ctx2d    = canvas.getContext('2d');

  // ---- State -------------------------------------------------------------
  var audioCtx = null;
  var audioBuffer = null;          // decoded full track (for drawing + export)
  var audioEl = new Audio();       // playback
  audioEl.preload = 'auto';
  var objectURL = null;
  var duration = 0;
  var peaks = null;                // Float32Array of |amplitude| per pixel column
  var sel = { start: 0, end: 0 };
  var format = 'mp3';
  var playMode = null;             // 'sel' | 'full' | null
  var rafId = 0;
  var drag = null;
  var cueTime = 0;                 // gold cue marker (s) — static; play-from point & snap target

  if (!window.lamejs) {            // vendored encoder missing → fall back to WAV
    format = 'wav';
    if (fmtMp3) { fmtMp3.disabled = true; fmtMp3.title = 'MP3 encoder unavailable — using WAV'; fmtMp3.classList.remove('is-active'); }
    if (fmtWav) { fmtWav.classList.add('is-active'); }
  }

  // ---- Helpers -----------------------------------------------------------
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  function fmtTime(t) {
    t = Math.max(0, t);
    var m = Math.floor(t / 60);
    var s = Math.floor(t % 60);
    return m + ':' + (s < 10 ? '0' + s : s);
  }

  function setBusy(btn, busy) {
    btn.classList.toggle('is-busy', busy);
    btn.disabled = busy;
  }

  function showStatus(msg, isError) {
    statusEl.textContent = msg;
    statusEl.classList.toggle('is-error', !!isError);
    statusEl.hidden = false;
  }
  function clearStatus() { statusEl.hidden = true; statusEl.textContent = ''; }

  // ---- Load / extract ----------------------------------------------------
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var url = (urlInput.value || '').trim();
    if (!url) { urlInput.focus(); return; }
    loadAudio(url);
  });

  function loadAudio(url) {
    setBusy(loadBtn, true);
    clearStatus();
    fetch('extract.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'url=' + encodeURIComponent(url)
    }).then(function (resp) {
      readApiCount(resp);                       // refresh the monthly-quota readout
      if (!resp.ok) {
        return resp.json().catch(function () { return {}; }).then(function (j) {
          throw new Error(j.error || ('Request failed (' + resp.status + ').'));
        });
      }
      var title = 'audio';
      try { title = decodeURIComponent(resp.headers.get('X-Audio-Title') || 'audio'); } catch (e2) {}
      return resp.arrayBuffer().then(function (buf) { return { buf: buf, title: title }; });
    }).then(function (data) {
      if (!data.buf || data.buf.byteLength === 0) { throw new Error('No audio was returned.'); }
      return setupTrack(data.buf, data.title);
    }).then(function () {
      clearStatus();
      editor.hidden = false;
      requestAnimationFrame(function () { resizeCanvas(); });
    }).catch(function (err) {
      showStatus(err && err.message ? err.message : 'Something went wrong.', true);
    }).then(function () {
      setBusy(loadBtn, false);
    });
  }

  function getCtx() {
    if (audioCtx) { return audioCtx; }
    try { audioCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: EXPORT_SR }); }
    catch (e) { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); }
    return audioCtx;
  }

  function setupTrack(buf, title) {
    stopPlayback();
    if (objectURL) { URL.revokeObjectURL(objectURL); objectURL = null; }

    var blob = new Blob([buf], { type: 'audio/mpeg' });
    objectURL = URL.createObjectURL(blob);
    audioEl.src = objectURL;

    trackEl.textContent = title;
    trackEl.title = title;

    return new Promise(function (resolve, reject) {
      // decodeAudioData detaches its input, so hand it a copy.
      getCtx().decodeAudioData(buf.slice(0), function (decoded) {
        audioBuffer = decoded;
        duration = decoded.duration;

        var len = Math.min(DEFAULT_LEN, duration);
        if (duration < MIN_LEN) { len = duration; }
        sel.start = 0;
        sel.end = clamp(len, Math.min(MIN_LEN, duration), Math.min(MAX_LEN, duration));
        cueTime = 0;

        peaks = null;
        regionEl.setAttribute('aria-valuemax', duration.toFixed(1));
        // Wait for the <audio> element to be seekable before resolving.
        if (audioEl.readyState >= 1) { resolve(); }
        else {
          audioEl.addEventListener('loadedmetadata', function once() {
            audioEl.removeEventListener('loadedmetadata', once); resolve();
          });
          audioEl.addEventListener('error', function onerr() {
            audioEl.removeEventListener('error', onerr); resolve(); // still usable for export
          });
        }
      }, function () {
        reject(new Error('Could not decode the audio.'));
      });
    });
  }

  // ---- Waveform ----------------------------------------------------------
  function computePeaks(width) {
    width = Math.max(1, Math.floor(width));
    var out = new Float32Array(width);
    if (!audioBuffer) { return out; }
    var len = audioBuffer.length;
    var ch0 = audioBuffer.getChannelData(0);
    var ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : null;
    var per = len / width;
    for (var i = 0; i < width; i++) {
      var s = Math.floor(i * per);
      var e = Math.floor((i + 1) * per);
      if (e <= s) { e = s + 1; }
      if (e > len) { e = len; }
      var max = 0;
      for (var j = s; j < e; j++) {
        var v = ch1 ? (Math.abs(ch0[j]) + Math.abs(ch1[j])) * 0.5 : Math.abs(ch0[j]);
        if (v > max) { max = v; }
      }
      out[i] = max;
    }
    return out;
  }

  function resizeCanvas() {
    var rect = waveWrap.getBoundingClientRect();
    if (rect.width === 0) { return; }
    var dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    peaks = computePeaks(rect.width);
    drawWave();
    layoutRegion();
    syncInputs();
    setCue(cueTime);
    if (playMode) { updateProgress(audioEl.currentTime || 0); }
    if (audioBuffer) { playhead.classList.add('is-on'); }
  }

  function cssColor(name, fallback) {
    var v = getComputedStyle(root).getPropertyValue(name);
    return (v && v.trim()) || fallback;
  }

  function drawWave() {
    if (!peaks) { return; }
    var rect = waveWrap.getBoundingClientRect();
    var W = rect.width, H = rect.height, mid = H / 2;
    ctx2d.clearRect(0, 0, W, H);

    var muted  = cssColor('--gs-line-2', '#2a385c');
    var accent = cssColor('--gs-accent', '#3ba9ff');
    var amp = H * 0.46;

    var x0 = (sel.start / duration) * W;
    var x1 = (sel.end / duration) * W;

    for (var x = 0; x < W; x++) {
      var p = peaks[x] || 0;
      var h = Math.max(0.5, p * amp);
      var inSel = (x >= x0 && x <= x1);
      ctx2d.fillStyle = inSel ? accent : muted;
      ctx2d.fillRect(x, mid - h, 1, h * 2);
    }
  }

  function layoutRegion() {
    if (!duration) { return; }
    regionEl.style.left  = (sel.start / duration * 100) + '%';
    regionEl.style.width = ((sel.end - sel.start) / duration * 100) + '%';
    regionEl.setAttribute('aria-valuenow', sel.start.toFixed(1));
    regionEl.setAttribute('aria-valuetext',
      'from ' + sel.start.toFixed(1) + 's to ' + sel.end.toFixed(1) + 's');
  }

  function syncInputs() {
    var len = sel.end - sel.start;
    startInp.value = sel.start.toFixed(2);
    lenInp.value = len.toFixed(2);
    lenBadge.textContent = len.toFixed(1) + 's';
    lenBadge.classList.toggle('is-over', len > MAX_LEN + 0.001);
  }

  function refresh() { drawWave(); layoutRegion(); syncInputs(); }

  // ---- Pointer interaction ----------------------------------------------
  function localX(e) {
    var rect = waveWrap.getBoundingClientRect();
    return clamp(e.clientX - rect.left, 0, rect.width);
  }
  function xToTime(x) {
    var rect = waveWrap.getBoundingClientRect();
    return clamp(x / rect.width * duration, 0, duration);
  }

  // Lightly snap the selection start to the gold cue marker when it passes
  // nearby, so the clip can be lined up with a spot you've pinpointed.
  function snapStart(start, end, mode) {
    if (!audioEl.paused) { return start; }
    var rect = waveWrap.getBoundingClientRect();
    if (!rect.width) { return start; }
    var snapT = SNAP_PX / rect.width * duration;
    if (Math.abs(start - cueTime) > snapT) { return start; }
    return (mode === 'move')
      ? clamp(cueTime, 0, duration - (end - start))
      : clamp(cueTime, Math.max(0, end - MAX_LEN), end - MIN_LEN); // resize-l
  }

  waveWrap.addEventListener('pointerdown', function (e) {
    if (!audioBuffer) { return; }
    var t = xToTime(localX(e));
    var isPlayhead = e.target.getAttribute && e.target.getAttribute('data-playhead');
    var edge = e.target.getAttribute && e.target.getAttribute('data-edge');
    var onRegion = e.target.closest && e.target.closest('.gs-region');

    if (isPlayhead) { drag = { mode: 'playhead' }; }
    else if (edge === 'l') { drag = { mode: 'resize-l' }; }
    else if (edge === 'r') { drag = { mode: 'resize-r' }; }
    else if (onRegion) { drag = { mode: 'move', grab: t - sel.start }; }
    else { drag = { mode: 'create', anchor: t, moved: false }; }

    // Changing the selection while it's playing pauses playback, so it can't
    // keep playing outside the new bounds.
    if (drag.mode !== 'playhead' && playMode === 'sel') { stopPlayback(); }
    if (drag.mode === 'playhead') { seek(t); }

    try { waveWrap.setPointerCapture(e.pointerId); } catch (e4) {}
    regionEl.classList.toggle('is-dragging', drag.mode === 'move');
    e.preventDefault();
  });

  waveWrap.addEventListener('pointermove', function (e) {
    if (!drag) { return; }
    var t = xToTime(localX(e));

    if (drag.mode === 'playhead') {
      seek(t);
      return;
    } else if (drag.mode === 'resize-l') {
      sel.start = clamp(t, Math.max(0, sel.end - MAX_LEN), sel.end - MIN_LEN);
      sel.start = snapStart(sel.start, sel.end, 'resize-l');
    } else if (drag.mode === 'resize-r') {
      sel.end = clamp(t, sel.start + MIN_LEN, Math.min(duration, sel.start + MAX_LEN));
    } else if (drag.mode === 'move') {
      var len = sel.end - sel.start;
      var ns = clamp(t - drag.grab, 0, duration - len);
      ns = snapStart(ns, ns + len, 'move');
      sel.start = ns;
      sel.end = ns + len;
    } else if (drag.mode === 'create') {
      var a = drag.anchor, b = t;
      if (Math.abs(b - a) > 0.05) { drag.moved = true; }
      var s = Math.min(a, b), en = Math.max(a, b);
      if (en - s > MAX_LEN) { if (b >= a) { en = s + MAX_LEN; } else { s = en - MAX_LEN; } }
      sel.start = clamp(s, 0, duration);
      sel.end = clamp(Math.max(en, s + Math.min(MIN_LEN, duration)), 0, duration);
    }
    refresh();
  });

  function endDrag(e) {
    if (!drag) { return; }
    if (drag.mode === 'create' && !drag.moved) {
      seek(xToTime(localX(e)));                 // a plain click moves the playhead
    }
    regionEl.classList.remove('is-dragging');
    try { waveWrap.releasePointerCapture(e.pointerId); } catch (e3) {}
    drag = null;
  }
  waveWrap.addEventListener('pointerup', endDrag);
  waveWrap.addEventListener('pointercancel', endDrag);

  // Keyboard nudging on the focused region.
  regionEl.addEventListener('keydown', function (e) {
    if (!audioBuffer) { return; }
    var step = e.shiftKey ? 1 : 0.25;
    var len = sel.end - sel.start;
    if (e.key === 'ArrowLeft') { sel.start = clamp(sel.start - step, 0, duration - len); sel.end = sel.start + len; }
    else if (e.key === 'ArrowRight') { sel.start = clamp(sel.start + step, 0, duration - len); sel.end = sel.start + len; }
    else if (e.key === 'ArrowUp') { sel.end = clamp(sel.end + step, sel.start + MIN_LEN, Math.min(duration, sel.start + MAX_LEN)); }
    else if (e.key === 'ArrowDown') { sel.end = clamp(sel.end - step, sel.start + MIN_LEN, sel.start + MAX_LEN); }
    else { return; }
    refresh();
    e.preventDefault();
  });

  // Left/Right arrows nudge the gold cue marker for micro-adjustments, so you
  // can fine-tune the spot without losing it. The region slider keeps its own
  // arrows (it calls preventDefault, which we honour so they don't double-fire),
  // and typing in any field is never hijacked.
  document.addEventListener('keydown', function (e) {
    if (editor.hidden || !audioBuffer || e.defaultPrevented) { return; }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') { return; }
    var tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') { return; }
    var step = e.shiftKey ? 0.5 : 0.05;
    seek(cueTime + (e.key === 'ArrowLeft' ? -step : step));
    e.preventDefault();
  });

  // ---- Numeric inputs ----------------------------------------------------
  startInp.addEventListener('change', function () {
    var len = sel.end - sel.start;
    var v = parseFloat(startInp.value);
    if (isNaN(v)) { syncInputs(); return; }
    sel.start = clamp(v, 0, Math.max(0, duration - len));
    sel.end = sel.start + len;
    refresh();
  });
  lenInp.addEventListener('change', function () {
    var v = parseFloat(lenInp.value);
    if (isNaN(v)) { syncInputs(); return; }
    var len = clamp(v, MIN_LEN, Math.min(MAX_LEN, duration));
    if (sel.start + len > duration) { sel.start = Math.max(0, duration - len); }
    sel.end = sel.start + len;
    refresh();
  });

  // ---- Playback ----------------------------------------------------------
  // Move the gold cue marker (the static play-from point). While paused we line
  // the audio element up there too, so the next Preview starts from the marker.
  function seek(t) {
    setCue(t);
    if (audioEl.paused) { try { audioEl.currentTime = clamp(t, 0, duration); } catch (e) {} }
  }

  function play(mode) {
    playMode = mode;
    if (mode === 'sel') {
      try { audioEl.currentTime = sel.start; } catch (e) {}
    } else { // 'full' → start from the gold cue marker (wrap to 0 if it's at the end)
      var startAt = (cueTime >= duration - 0.05) ? 0 : cueTime;
      try { audioEl.currentTime = startAt; } catch (e2) {}
    }
    progress.classList.add('is-on');
    var p = audioEl.play();
    if (p && p.catch) { p.catch(function () {}); }
    setPlayUI(true);
    tick();
  }

  function stopPlayback() {
    audioEl.pause();
    playMode = null;
    setPlayUI(false);
    progress.classList.remove('is-on');
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    // The cue stays put; just return the time readout to it.
    timeEl.textContent = fmtTime(cueTime) + ' / ' + fmtTime(duration);
  }

  function setPlayUI(playing) {
    var selPlaying = playing && playMode === 'sel';
    var fullPlaying = playing && playMode === 'full';

    // Selection button: play ⇄ pause.
    var pi = playBtn.querySelector('.gs-icon-play');
    var pa = playBtn.querySelector('.gs-icon-pause');
    var txt = playBtn.querySelector('.gs-play-text');
    if (pi) { pi.hidden = selPlaying; }
    if (pa) { pa.hidden = !selPlaying; }
    if (txt) { txt.textContent = selPlaying ? 'Pause' : 'Play selection'; }

    // Full-track button: the .is-playing class drives both the play⇄pause icon
    // swap (via CSS) and the active highlight, so it's unmistakable that the
    // whole track — not the selection — is playing.
    playAllBtn.classList.toggle('is-playing', fullPlaying);
    playAllBtn.setAttribute('aria-pressed', fullPlaying ? 'true' : 'false');

    playhead.classList.add('is-on');
  }

  function tick() {
    if (rafId) { cancelAnimationFrame(rafId); }
    var loop = function () {
      var t = audioEl.currentTime;
      if (playMode === 'sel' && t >= sel.end - 0.005) {
        if (loopChk.checked) { audioEl.currentTime = sel.start; t = sel.start; }
        else { stopPlayback(); return; }
      }
      if (playMode === 'full' && t >= duration - 0.02) { stopPlayback(); return; }
      updateProgress(t);
      rafId = requestAnimationFrame(loop);
    };
    rafId = requestAnimationFrame(loop);
  }

  // Position the static gold cue marker. The readout follows it only while
  // paused, so a playing progress marker keeps the time display.
  function setCue(t) {
    if (!duration) { return; }
    cueTime = clamp(t, 0, duration);
    playhead.style.left = (cueTime / duration * 100) + '%';
    if (audioEl.paused) { timeEl.textContent = fmtTime(cueTime) + ' / ' + fmtTime(duration); }
  }

  // Position the live progress marker as the track plays.
  function updateProgress(t) {
    if (!duration) { return; }
    t = clamp(t, 0, duration);
    progress.style.left = (t / duration * 100) + '%';
    timeEl.textContent = fmtTime(t) + ' / ' + fmtTime(duration);
  }

  playBtn.addEventListener('click', function () {
    if (!audioBuffer) { return; }
    if (playMode === 'sel' && !audioEl.paused) { stopPlayback(); }
    else { play('sel'); }
  });
  playAllBtn.addEventListener('click', function () {
    if (!audioBuffer) { return; }
    if (playMode === 'full' && !audioEl.paused) { stopPlayback(); }
    else { play('full'); }       // play() starts from the gold cue marker
  });
  audioEl.addEventListener('ended', function () { stopPlayback(); });
  audioEl.addEventListener('pause', function () { setPlayUI(false); });

  // ---- Format toggle -----------------------------------------------------
  function pickFormat(f) {
    if (f === 'mp3' && !window.lamejs) { return; }
    format = f;
    fmtMp3.classList.toggle('is-active', f === 'mp3');
    fmtWav.classList.toggle('is-active', f === 'wav');
  }
  fmtMp3.addEventListener('click', function () { pickFormat('mp3'); });
  fmtWav.addEventListener('click', function () { pickFormat('wav'); });

  // ---- Export ------------------------------------------------------------
  function currentExt() { return (format === 'mp3' && window.lamejs) ? 'mp3' : 'wav'; }

  function encodeClip(ext) {
    var clip = trimBuffer();
    return (ext === 'mp3') ? encodeMp3(clip) : encodeWav(clip);
  }

  exportBtn.addEventListener('click', function () {
    if (!audioBuffer) { return; }
    var ext = currentExt();
    var filename = makeFilename(ext);

    // Unchecked + supported → open a native Save dialog so the user can choose
    // the name/location. It must be called inside this click (it needs the user
    // gesture), so we open it before the encode work.
    if (!useTitleChk.checked && window.showSaveFilePicker) {
      saveWithPicker(filename, ext);
      return;
    }

    // Checked (or no picker support) → download straight away with the title name.
    setBusy(exportBtn, true);
    setTimeout(function () {                   // let the spinner paint first
      try {
        downloadBlob(encodeClip(ext), filename);
      } catch (err) {
        showStatus('Could not generate the clip: ' + (err && err.message ? err.message : err), true);
      } finally {
        setBusy(exportBtn, false);
      }
    }, 30);
  });

  function saveWithPicker(filename, ext) {
    var accept = (ext === 'mp3') ? { 'audio/mpeg': ['.mp3'] } : { 'audio/wav': ['.wav'] };
    window.showSaveFilePicker({
      suggestedName: filename,
      types: [{ description: 'Audio clip', accept: accept }]
    }).then(function (handle) {
      setBusy(exportBtn, true);
      var blob = encodeClip(ext);
      return handle.createWritable().then(function (w) {
        return w.write(blob).then(function () { return w.close(); });
      });
    }).catch(function (err) {
      if (err && err.name === 'AbortError') { return; }   // user cancelled the dialog
      try { downloadBlob(encodeClip(ext), filename); }    // anything else → normal download
      catch (e) { showStatus('Could not save the clip: ' + (e && e.message ? e.message : e), true); }
    }).then(function () {
      setBusy(exportBtn, false);
    });
  }

  function trimBuffer() {
    var sr = audioBuffer.sampleRate;
    var chs = audioBuffer.numberOfChannels;
    var s = Math.floor(sel.start * sr);
    var e = Math.min(audioBuffer.length, Math.floor(sel.end * sr));
    var n = Math.max(0, e - s);

    var channels = [];
    var c;
    for (c = 0; c < chs; c++) {
      channels.push(audioBuffer.getChannelData(c).slice(s, e));
    }

    if (normChk.checked) {
      var peak = 0;
      for (c = 0; c < chs; c++) {
        var d = channels[c];
        for (var i = 0; i < n; i++) { var a = Math.abs(d[i]); if (a > peak) { peak = a; } }
      }
      if (peak > 0) {
        var g = NORM_TARGET / peak;
        for (c = 0; c < chs; c++) { for (var k = 0; k < n; k++) { channels[c][k] *= g; } }
      }
    }

    if (fadeChk.checked) {
      var fade = Math.min(Math.floor(FADE_SEC * sr), Math.floor(n / 2));
      for (c = 0; c < chs; c++) {
        var ch = channels[c];
        for (var f = 0; f < fade; f++) {
          var w = f / fade;
          ch[f] *= w;
          ch[n - 1 - f] *= w;
        }
      }
    }

    return { channels: channels, sampleRate: sr, length: n, numberOfChannels: chs };
  }

  function floatToInt16(f) {
    var v = Math.max(-1, Math.min(1, f));
    return v < 0 ? v * 0x8000 : v * 0x7fff;
  }

  function encodeWav(clip) {
    var ch = clip.numberOfChannels, n = clip.length, sr = clip.sampleRate;
    var bytesPerSample = 2;
    var blockAlign = ch * bytesPerSample;
    var dataLen = n * blockAlign;
    var buffer = new ArrayBuffer(44 + dataLen);
    var view = new DataView(buffer);

    function wstr(off, s) { for (var i = 0; i < s.length; i++) { view.setUint8(off + i, s.charCodeAt(i)); } }
    wstr(0, 'RIFF'); view.setUint32(4, 36 + dataLen, true); wstr(8, 'WAVE');
    wstr(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
    view.setUint16(22, ch, true); view.setUint32(24, sr, true);
    view.setUint32(28, sr * blockAlign, true); view.setUint16(32, blockAlign, true);
    view.setUint16(34, 16, true); wstr(36, 'data'); view.setUint32(40, dataLen, true);

    var off = 44;
    for (var i = 0; i < n; i++) {
      for (var c = 0; c < ch; c++) {
        view.setInt16(off, floatToInt16(clip.channels[c][i]), true);
        off += 2;
      }
    }
    return new Blob([view], { type: 'audio/wav' });
  }

  function encodeMp3(clip) {
    var ch = Math.min(2, clip.numberOfChannels);
    var sr = clip.sampleRate, n = clip.length;
    var enc = new window.lamejs.Mp3Encoder(ch, sr, MP3_KBPS);

    var left = new Int16Array(n);
    var right = ch > 1 ? new Int16Array(n) : null;
    var i;
    for (i = 0; i < n; i++) { left[i] = floatToInt16(clip.channels[0][i]); }
    if (right) { for (i = 0; i < n; i++) { right[i] = floatToInt16(clip.channels[1][i]); } }

    var data = [];
    var block = 1152;
    for (i = 0; i < n; i += block) {
      var l = left.subarray(i, i + block);
      var chunk = right ? enc.encodeBuffer(l, right.subarray(i, i + block)) : enc.encodeBuffer(l);
      if (chunk.length > 0) { data.push(new Uint8Array(chunk)); }
    }
    var end = enc.flush();
    if (end.length > 0) { data.push(new Uint8Array(end)); }
    return new Blob(data, { type: 'audio/mpeg' });
  }

  function makeFilename(ext) {
    var base = (trackEl.textContent || 'goal-song').trim();
    base = base.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!base) { base = 'goal-song'; }
    return base + '.' + ext;
  }

  function downloadBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  // ---- API quota readout -------------------------------------------------
  // RapidAPI returns the monthly request quota in response headers. We surface
  // it in the footer and cache the last value this browser saw in localStorage,
  // so the count is visible on the next visit until a fresh load refreshes it.
  var API_LS_REM = 'gsApiRemaining', API_LS_LIM = 'gsApiLimit';

  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

  function renderApiCount(remaining, limit) {
    if (!apiEl) { return; }
    if (!limit || isNaN(limit)) { limit = 300; }
    var used = Math.max(0, limit - remaining);
    if (apiUsedEl)  { apiUsedEl.textContent = String(used); }
    if (apiLimitEl) { apiLimitEl.textContent = String(limit); }
    if (apiRemEl)   { apiRemEl.textContent = Math.max(0, remaining) + ' left'; }
    apiEl.classList.toggle('is-low', remaining > 0 && remaining <= Math.max(5, Math.round(limit * 0.1)));
    apiEl.classList.toggle('is-out', remaining <= 0);
  }

  function setApiCount(remaining, limit) {
    if (isNaN(remaining)) { return; }
    if (!limit || isNaN(limit)) {
      var stored = parseInt(lsGet(API_LS_LIM), 10);
      limit = isNaN(stored) ? 300 : stored;
    }
    lsSet(API_LS_REM, String(remaining));
    lsSet(API_LS_LIM, String(limit));
    renderApiCount(remaining, limit);
  }

  function readApiCount(resp) {
    try {
      var rem = resp.headers.get('X-RateLimit-Requests-Remaining');
      if (rem === null || rem === '') { return; }
      var lim = resp.headers.get('X-RateLimit-Requests-Limit');
      setApiCount(parseInt(rem, 10), lim ? parseInt(lim, 10) : null);
    } catch (e) {}
  }

  (function initApiCount() {
    var rem = parseInt(lsGet(API_LS_REM), 10);
    if (!isNaN(rem)) {
      var lim = parseInt(lsGet(API_LS_LIM), 10);
      renderApiCount(rem, isNaN(lim) ? 300 : lim);
    }
  })();

  // ---- Resize handling ---------------------------------------------------
  var resizeTimer = 0;
  if (window.ResizeObserver) {
    new ResizeObserver(function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(resizeCanvas, 80);
    }).observe(waveWrap);
  } else {
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(resizeCanvas, 80);
    });
  }

  // Recolour the waveform when the site theme flips (canvas can't use CSS vars).
  function onThemeChange() { if (peaks) { drawWave(); } }
  try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', onThemeChange); } catch (e) {}
  if (window.MutationObserver) {
    new MutationObserver(onThemeChange).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }
})();
