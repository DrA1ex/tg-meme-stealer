import assert from 'node:assert/strict';
import test from 'node:test';
import { formatPublicationPosts } from '../src/core/publications.js';

test('publication details include failed post diagnostics and source link', () => {
  const result = formatPublicationPosts({ id: 345, status: 'published' }, [
    { position: 4, chatId: '-1001234567890', messageId: 12, sendState: 'failed', attemptCount: 3,
      lastError: '400: Bad Request: IMAGE_PROCESS_FAILED <test>' }
  ]);
  assert.match(result, /#4 failed \(3 attempts\)/);
  assert.match(result, /https:\/\/t\.me\/c\/1234567890\/12/);
  assert.match(result, /IMAGE_PROCESS_FAILED &lt;test&gt;/);
});
