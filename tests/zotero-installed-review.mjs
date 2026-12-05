// Explicit, read-only real-client verification. No local Zotero writes or model calls.
import { chromium } from 'playwright-core';
import { readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

if (process.env.SCHOLAR_ZOTERO_REAL_REVIEW !== '1') throw new Error('Explicit real Zotero review required');
const session = JSON.parse((await readFile('.build/live-review-session.json', 'utf8')).replace(/^\uFEFF/, ''));
assert.ok(session.library.includes('\\.build\\live-review\\'));
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${session.port}`);
try {
  const page = browser.contexts()[0].pages()[0];
  const call = (command, args = {}) => page.evaluate(({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args), { command, args });
  assert.equal((await call('bootstrap')).library.toLowerCase(), session.library.toLowerCase());
  const status = await call('zotero_status');
  assert.equal(status.read_only, true);
  const result = { realClientTested: true, connectionState: status.state, apiVersion: status.api_version, schemaVersion: status.schema_version, serverIdPresent: Boolean(status.server_id), readOnly: true, checks: [], fullIntegrationPassed: false };
  if (status.state === 'connected') {
    assert.equal(status.api_version, '3');
    assert.ok(status.server_id);
    const first = await call('zotero_sync');
    const cached = await call('zotero_cached');
    assert.equal(cached.server_id, first.server_id);
    assert.equal(cached.items.length, first.items.length);
    assert.equal(cached.collections.length, first.collections.length);
    const refreshed = await call('zotero_sync');
    assert.equal(refreshed.server_id, first.server_id);
    result.items = refreshed.items.length;
    result.collections = refreshed.collections.length;
    result.checks.push('native backend API version and identity', 'read-only metadata sync', 'local metadata cache', 'manual incremental refresh');
    result.fullIntegrationPassed = false; // Actual PDF attachments and library switching are separate checks.
    result.metadataSyncPassed = true;
  } else if (status.state === 'disabled') {
    assert.match(status.message, /未开启/);
    result.checks.push('actual disabled API reported with enablement guidance');
  } else {
    result.checks.push('actual connection state reported; synchronization remains unverified');
  }
  await writeFile('.build/qa/zotero-installed-result.json', JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
} finally {
  await browser.close().catch(() => {});
}
