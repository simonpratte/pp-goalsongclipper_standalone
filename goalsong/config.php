<?php
/**
 * Goal Song Clipper — configuration
 *
 * Audio is fetched from a third-party YouTube-audio API and streamed straight
 * through to the browser — nothing is written to disk. Every value can be
 * overridden with an environment variable. The API key is read from the
 * environment, or failing that from an untracked config.secret.php that
 * returns the key as a string (so the key never lives in this file).
 */
declare(strict_types=1);

$apiKey = getenv('GOALSONG_RAPIDAPI_KEY') ?: '';
if ($apiKey === '' && is_file(__DIR__ . '/config.secret.php')) {
    $apiKey = (string) (require __DIR__ . '/config.secret.php');
}

return [
    // ---- Extraction API ----------------------------------------------------
    // Endpoint is GET https://{api_host}{api_path}?id={videoId}, returning JSON
    // with a `link` (audio URL) and `title`. To use a different provider, set
    // these and adjust gs_resolve_audio_url() in lib.php to its response shape.
    'api_host' => getenv('GOALSONG_API_HOST') ?: 'youtube-mp36.p.rapidapi.com',
    'api_path' => getenv('GOALSONG_API_PATH') ?: '/dl',
    'api_key'  => $apiKey,

    // ---- Timing / limits ---------------------------------------------------
    'process_timeout'  => (int) (getenv('GOALSONG_TIMEOUT') ?: 45),                 // overall budget (s)
    'poll_interval'    => (int) (getenv('GOALSONG_POLL_INTERVAL') ?: 2),            // gap between "processing" polls (s)
    'max_stream_bytes' => (int) (getenv('GOALSONG_MAX_BYTES') ?: 30 * 1024 * 1024), // hard cap on streamed size

    // ---- Lightweight per-session throttle ----------------------------------
    'min_interval_sec' => (int) (getenv('GOALSONG_MIN_INTERVAL') ?: 4),
    'max_per_hour'     => (int) (getenv('GOALSONG_MAX_PER_HOUR') ?: 40),
];
