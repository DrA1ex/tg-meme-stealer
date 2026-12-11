# Photo publication recovery

An explicit Bot API HTTP 400 IMAGE_PROCESS_FAILED from sendPhoto or sendMediaGroup
triggers up to two additional sends: retry the same files after two seconds, then
refresh the source messages and download the complete post again before the final
send. Other 400 responses and indeterminate delivery outcomes are not retried by
this recovery. The existing publication lease, rate limiter, and durable send
state transitions are reused.

The downloader inspects bounded photo headers (JPEG, PNG, GIF, WebP) and reports
format, dimensions when available, size and suspicious conditions. Header checks
are advisory, not a full image integrity test. Declared size may represent a
different Telegram photo variant and is not assumed to be the exact download size.
No image re-encoding or new dependency is introduced.

On exhausted image recovery, the final attempt directory is renamed to
publication-failed-* and retained under sync.mediaDir. The existing
sync.mediaMaxAgeHours (default 24) controls expiry. Stale retention cleanup runs
at downloader startup and periodically on subsequent downloads, not on a
separate timer. Protect access to this directory because it contains original
source media. The error digest includes the source message and recovery details;
server logs contain the complete diagnostic fields. /publication ID shows failed
post status, attempts, last error, and channel-message links when available.
