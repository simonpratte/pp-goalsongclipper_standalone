<?php
/**
 * Goal Song Clipper — extraction endpoint
 *
 * POST { url } (form-encoded or JSON) → resolves a downloadable audio URL via
 * the configured API, then streams those bytes back as audio/mpeg with the
 * video title in the `X-Audio-Title` header. Nothing is written to disk: the
 * remote audio is piped straight through to the browser, which does the
 * trimming and re-encoding locally.
 */
declare(strict_types=1);

session_start();

$config = require __DIR__ . '/config.php';
require __DIR__ . '/lib.php';

header('X-Content-Type-Options: nosniff');

// ---- Validate the request --------------------------------------------------
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
    gs_json_error(405, 'Method not allowed.');
}

$url = $_POST['url'] ?? null;
if ($url === null) {
    $raw = file_get_contents('php://input');
    if ($raw !== false && $raw !== '') {
        $json = json_decode($raw, true);
        if (is_array($json)) {
            $url = $json['url'] ?? null;
        }
    }
}
if (!is_string($url) || trim($url) === '') {
    gs_json_error(400, 'Please paste a YouTube link.');
}

$videoId = gs_extract_video_id($url);
if ($videoId === null) {
    gs_json_error(422, 'That does not look like a valid YouTube video link.');
}

if (($config['api_key'] ?? '') === '') {
    gs_json_error(500, 'The audio service is not configured on the server.');
}

gs_throttle($config);

// ---- Resolve a downloadable audio URL --------------------------------------
$res = gs_resolve_audio_url($config, $videoId);

// Surface the provider's monthly request quota to the browser (best-effort);
// sent on both the audio response and the error path so the UI can show it.
$rate = $res['rate'] ?? ['remaining' => null, 'limit' => null];
$sendRateHeaders = static function () use ($rate): void {
    if ($rate['remaining'] !== null) { header('X-RateLimit-Requests-Remaining: ' . (int) $rate['remaining']); }
    if ($rate['limit']     !== null) { header('X-RateLimit-Requests-Limit: '     . (int) $rate['limit']); }
};

if (!$res['ok']) {
    $sendRateHeaders();
    $http = (int) ($res['http'] ?? 0);
    $code = $http === 429 ? 429 : 502;
    gs_json_error($code, $res['message'] ?? 'Could not get audio for that video.');
}

// ---- Stream the audio back -------------------------------------------------
$title = ($res['title'] ?? '') !== '' ? $res['title'] : 'audio';

$stream = gs_stream_audio(
    $res['link'],
    (int) $config['max_stream_bytes'],
    (int) $config['process_timeout'],
    'https://' . $config['api_host'] . '/',
    static function () use ($title, $sendRateHeaders): void {
        header('Content-Type: audio/mpeg');
        header('Cache-Control: no-store');
        header('X-Audio-Title: ' . rawurlencode($title));
        header('Content-Disposition: inline; filename="audio.mp3"');
        $sendRateHeaders();
    }
);

// If not a single byte was written, no audio headers were sent yet, so we can
// still return a clean JSON error.
if ($stream['bytes'] === 0) {
    gs_json_error(502, 'Could not download the audio (the service returned nothing).');
}

exit;
