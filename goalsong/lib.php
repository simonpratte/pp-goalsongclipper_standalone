<?php
/**
 * Goal Song Clipper — server helpers
 *
 * Pure-ish functions used by extract.php: input validation, the third-party
 * audio-API call, a streaming proxy and a small per-session throttle. Kept
 * free of side effects at include time so it is easy to test in isolation.
 */
declare(strict_types=1);

/** Send a JSON error response and stop. */
function gs_json_error(int $code, string $msg): void
{
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode(['error' => $msg], JSON_UNESCAPED_UNICODE);
    exit;
}

/**
 * Parse + validate a YouTube link and return the 11-char video id, or null.
 *
 * Only YouTube hosts are accepted. The id is the only thing we ever pass on
 * (rebuilt into a canonical watch URL / sent to the API), so arbitrary URLs —
 * and any injection vector they could carry — never reach a downstream call.
 */
function gs_extract_video_id(string $url): ?string
{
    $url = trim($url);

    // Already a bare id?
    if (preg_match('~^[A-Za-z0-9_-]{11}$~', $url)) {
        return $url;
    }

    if (!preg_match('~^https?://~i', $url)) {
        $url = 'https://' . $url;
    }
    $p = parse_url($url);
    if (!$p || empty($p['host'])) {
        return null;
    }

    $host = strtolower($p['host']);
    $host = preg_replace('~^www\.~', '', $host);
    $allowed = ['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be', 'youtube-nocookie.com'];
    if (!in_array($host, $allowed, true)) {
        return null;
    }

    $id = null;
    if ($host === 'youtu.be') {
        $id = trim($p['path'] ?? '', '/');
    } else {
        parse_str($p['query'] ?? '', $q);
        if (!empty($q['v'])) {
            $id = $q['v'];
        } elseif (preg_match('~^/(?:shorts|embed|v|live)/([A-Za-z0-9_-]{11})~', $p['path'] ?? '', $m)) {
            $id = $m[1];
        }
    }

    return (is_string($id) && preg_match('~^[A-Za-z0-9_-]{11}$~', $id)) ? $id : null;
}

/**
 * GET a URL and decode the JSON body.
 * Returns [httpStatus, decodedArrayOrNull, rawBody, responseHeaders].
 * Response header names are lower-cased for predictable lookups.
 */
function gs_http_get_json(string $url, array $headers, int $timeout): array
{
    $respHeaders = [];
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_HTTPHEADER     => $headers,
        CURLOPT_TIMEOUT        => $timeout,
        CURLOPT_CONNECTTIMEOUT => 10,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_MAXREDIRS      => 5,
        CURLOPT_SSL_VERIFYPEER => true,
        CURLOPT_HEADERFUNCTION => static function ($ch, string $line) use (&$respHeaders): int {
            $parts = explode(':', $line, 2);
            if (count($parts) === 2) {
                $respHeaders[strtolower(trim($parts[0]))] = trim($parts[1]);
            }
            return strlen($line);
        },
    ]);
    $body = curl_exec($ch);
    $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);

    $json = is_string($body) ? json_decode($body, true) : null;
    return [$code, is_array($json) ? $json : null, is_string($body) ? $body : '', $respHeaders];
}

/**
 * Ask the configured API for a downloadable audio URL for $videoId.
 *
 * Many of these APIs convert on demand, so a first call can return a
 * "processing" status; we poll until a link appears or the time budget runs
 * out. Returns ['ok' => bool, 'link' => ?, 'title' => ?, 'http' => int,
 * 'message' => ?, 'rate' => ['remaining' => ?int, 'limit' => ?int]]. The rate
 * info is the provider's monthly quota, read from the last API response.
 */
function gs_resolve_audio_url(array $cfg, string $videoId): array
{
    $url = 'https://' . $cfg['api_host'] . $cfg['api_path'] . '?id=' . rawurlencode($videoId);
    $headers = [
        'x-rapidapi-key: '  . $cfg['api_key'],
        'x-rapidapi-host: ' . $cfg['api_host'],
    ];

    $deadline = microtime(true) + max(5, (int) $cfg['process_timeout']);
    $poll     = max(1, (int) $cfg['poll_interval']);
    $code     = 0;
    $lastMsg  = '';
    $rate     = ['remaining' => null, 'limit' => null];

    do {
        [$code, $json, , $hdr] = gs_http_get_json($url, $headers, 15);

        // Carry the provider's quota counters from whichever response had them.
        if (isset($hdr['x-ratelimit-requests-remaining']) && is_numeric($hdr['x-ratelimit-requests-remaining'])) {
            $rate['remaining'] = (int) $hdr['x-ratelimit-requests-remaining'];
        }
        if (isset($hdr['x-ratelimit-requests-limit']) && is_numeric($hdr['x-ratelimit-requests-limit'])) {
            $rate['limit'] = (int) $hdr['x-ratelimit-requests-limit'];
        }

        if ($code === 401 || $code === 403) {
            return ['ok' => false, 'http' => $code, 'rate' => $rate, 'message' => 'The audio service rejected the request (check the API key).'];
        }
        if ($code === 429) {
            return ['ok' => false, 'http' => 429, 'rate' => $rate, 'message' => 'The audio service is busy or the quota is used up. Try again later.'];
        }

        if (is_array($json)) {
            $status  = strtolower((string) ($json['status'] ?? ''));
            $link    = (string) ($json['link'] ?? '');
            $lastMsg = (string) ($json['msg'] ?? ($json['message'] ?? ''));

            if ($link !== '' && ($status === 'ok' || $status === '')) {
                return ['ok' => true, 'link' => $link, 'title' => trim((string) ($json['title'] ?? '')), 'rate' => $rate];
            }
            if ($status === 'fail' || $status === 'error') {
                break; // unrecoverable — stop polling
            }
            // anything else (processing / in process) → fall through and retry
        }

        if (microtime(true) + $poll >= $deadline) {
            break;
        }
        sleep($poll);
    } while (microtime(true) < $deadline);

    return ['ok' => false, 'http' => $code, 'rate' => $rate, 'message' => $lastMsg !== '' ? $lastMsg : 'Could not get audio for that video.'];
}

/**
 * Stream a remote audio URL straight to the client, in chunks, with a hard
 * size cap. $referer is sent with the request (some provider CDNs require it).
 * $onFirstByte is invoked exactly once, just before the first byte is written,
 * so the caller can emit headers only when bytes are actually flowing (a failed
 * fetch never sends audio headers). Returns ['ok' => bool, 'bytes' => int].
 */
function gs_stream_audio(string $url, int $maxBytes, int $timeout, string $referer, callable $onFirstByte): array
{
    if (!preg_match('~^https://~i', $url)) {
        return ['ok' => false, 'bytes' => 0];
    }

    $bytes   = 0;
    $started = false;
    $aborted = false;

    // Don't let output buffering hold the whole file in memory.
    while (ob_get_level() > 0) { @ob_end_flush(); }

    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_HTTPHEADER     => ['Accept: */*'],
        // Some provider CDNs (e.g. 123tokyo) 404 unless the request looks like a
        // browser hit referred from the API's own domain.
        CURLOPT_USERAGENT      => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        CURLOPT_REFERER        => $referer,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_MAXREDIRS      => 5,
        CURLOPT_CONNECTTIMEOUT => 10,
        CURLOPT_TIMEOUT        => max(10, $timeout),
        CURLOPT_FAILONERROR    => true, // HTTP >= 400 → curl error, write callback never fires
        CURLOPT_SSL_VERIFYPEER => true,
        CURLOPT_BUFFERSIZE     => 65536,
        CURLOPT_WRITEFUNCTION  => function ($ch, string $chunk) use (&$bytes, &$started, &$aborted, $maxBytes, $onFirstByte): int {
            $len = strlen($chunk);
            if ($bytes + $len > $maxBytes) { $aborted = true; return 0; } // exceeds cap → abort transfer
            if (!$started) { $started = true; $onFirstByte(); }
            echo $chunk;
            $bytes += $len;
            @flush();
            return $len;
        },
    ]);
    curl_exec($ch);
    curl_close($ch);

    return ['ok' => ($bytes > 0 && !$aborted), 'bytes' => $bytes];
}

/**
 * Per-session throttle: a minimum gap between requests and an hourly cap.
 * Emits a 429 and stops if either limit is exceeded.
 */
function gs_throttle(array $cfg): void
{
    $now = time();
    $history = array_values(array_filter(
        $_SESSION['gs_hist'] ?? [],
        static fn($t) => $t > $now - 3600
    ));
    $last = (int) ($_SESSION['gs_last'] ?? 0);

    if ($now - $last < $cfg['min_interval_sec']) {
        gs_json_error(429, 'Slow down a moment, then try again.');
    }
    if (count($history) >= $cfg['max_per_hour']) {
        gs_json_error(429, 'Hourly limit reached. Please try again later.');
    }

    $history[] = $now;
    $_SESSION['gs_hist'] = $history;
    $_SESSION['gs_last'] = $now;
}
