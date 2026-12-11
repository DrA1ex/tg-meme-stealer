import { formatPostCaption } from '../core/format.js';
import { getLogger } from '../core/logger.js';
import { withBotApiRetry } from './retry.js';
import { sleepWithSignal } from './rateLimitUtils.js';

const logger = getLogger('richPost');

export async function sendRichPost({ telegram, chatId, mediaDownloader, post, index, templates, rateLimiter, operationTimeoutMs, signal, onBeforeSend, onRetryableError, mediaContext = null, sleepFn = sleepWithSignal }) {
  let files = await mediaDownloader.downloadPostMedia(post, mediaContext || undefined);
  let pendingOperation = null;
  let finalImageError = null;
  let imageFailures = 0;
  let redownloads = 0;
  const caption = formatPostCaption(post, index, templates);
  const options = { rateLimiter, chatId, operationTimeoutMs, signal, onBeforeOperation: onBeforeSend, onRetryableError };
  try {
    if (files.length === 0) {
      return await withBotApiRetry(() => telegram.sendMessage(chatId, caption), {
        ...options, label: 'sendMessage'
      });
    }

    while (true) {
      const method = files.length > 1 ? 'sendMediaGroup' : files[0].kind === 'video' ? 'sendVideo' : 'sendPhoto';
      try {
        if (files.length > 1) {
          return await withBotApiRetry(
            () => telegram.sendMediaGroup(chatId, files.map((file, fileIndex) => ({
              type: file.kind === 'video' ? 'video' : 'photo',
              media: { source: file.path },
              ...(fileIndex === 0 ? { caption } : {})
            }))),
            { ...options, label: method }
          );
        }
        return await sendSingleMedia({ telegram, file: files[0], caption, ...options });
      } catch (error) {
        // Retry only an explicit Bot API rejection, never an unknown delivery
        // outcome (timeout, disconnect, cancellation, or lease loss).
        if (!isImageProcessError(error) || !files.some((file) => file.kind === 'photo')) throw error;
        imageFailures += 1;
        const diagnostics = {
          method, imageFailures, redownloads,
          mediaCount: files.length,
          files: files.map(({ kind, messageId, bytes, declaredBytes, photo }) => ({ kind, messageId, bytes, declaredBytes, photo }))
        };
        error.mediaDiagnostics = diagnostics;
        if (imageFailures >= 3) {
          finalImageError = error;
          throw error;
        }
        // Preserve the publisher's durable sending/pending state transitions.
        await onRetryableError?.({ error, attempt: imageFailures, maxRetries: 2 });
        logger.warn('Telegram rejected photo; retrying publication media', {
          sourceChatId: post.chatId, messageId: post.messageId, position: index + 1,
          ...diagnostics
        });
        await sleepFn(2000, signal);
        if (imageFailures === 2) {
          // Bypass the prefetched message map and resolve the current source
          // media again. Keep the old files until the new download succeeds.
          const fresh = await mediaDownloader.downloadPostMedia(post, { source: 'image-recovery' });
          const previous = files;
          files = fresh;
          redownloads += 1;
          await mediaDownloader.cleanupFiles?.(previous);
          if (!files.length) throw error;
        }
      }
    }
  } catch (error) {
    pendingOperation = getPendingTelegramOperation(error);
    throw error;
  } finally {
    if (pendingOperation) {
      scheduleCleanupAfterOperation(mediaDownloader, files, pendingOperation);
    } else {
      let retained = [];
      if (finalImageError && mediaDownloader.retainFailedFiles) {
        try {
          retained = await mediaDownloader.retainFailedFiles(files);
          finalImageError.mediaDiagnostics.retainedPaths = retained;
        } catch (error) {
          logger.warn('Failed to retain rejected media', { error: error?.message || String(error) });
        }
      }
      if (!retained.length) await mediaDownloader.cleanupFiles?.(files);
    }
  }
}

function isImageProcessError(error) {
  if (error?.indeterminate || error?.operationSettled) return false;
  const status = Number(error?.response?.error_code ?? error?.code ?? error?.status);
  const description = String(error?.response?.description || error?.description || error?.message || '');
  return status === 400 && /^(?:400:\s*)?(?:Bad Request:\s*)?IMAGE_PROCESS_FAILED$/i.test(description.trim());
}

async function sendSingleMedia({ telegram, chatId, file, caption, rateLimiter, operationTimeoutMs, signal, onBeforeOperation, onRetryableError }) {
  if (file.kind === 'video') {
    return withBotApiRetry(
      () => telegram.sendVideo(chatId, { source: file.path }, caption ? { caption } : undefined),
      { label: 'sendVideo', rateLimiter, chatId, operationTimeoutMs, signal, onBeforeOperation, onRetryableError }
    );
  }
  return withBotApiRetry(
    () => telegram.sendPhoto(chatId, { source: file.path }, caption ? { caption } : undefined),
    { label: 'sendPhoto', rateLimiter, chatId, operationTimeoutMs, signal, onBeforeOperation, onRetryableError }
  );
}

function getPendingTelegramOperation(error) {
  return error?.operationSettled && typeof error.operationSettled.then === 'function'
    ? error.operationSettled
    : null;
}

function scheduleCleanupAfterOperation(mediaDownloader, files, operationSettled) {
  void operationSettled
    .then(() => mediaDownloader.cleanupFiles?.(files))
    .catch((error) => {
      logger.warn('Deferred media cleanup failed', {
        files: files.length,
        error: error?.message || String(error)
      });
    });
}
