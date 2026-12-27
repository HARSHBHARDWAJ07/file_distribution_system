// Calls every public API route against a running system, uploads included, and
// checks the answers. Creates two throwaway accounts and deletes its files.
//   node scripts/smoke.mjs https://<gateway>       (default http://localhost:4000)
//   WORKER_WAIT_SECONDS=60 also waits for the worker's thumbnail and replica
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';

const base = (process.argv[2] || 'http://localhost:4000').replace(/\/+$/, '');
const workerWait = Number(process.env.WORKER_WAIT_SECONDS) || 0;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
let failures = 0;

async function call(method, path, { token, body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, data: json?.data, error: json?.error };
}

function expect(res, status, code) {
  assert.equal(res.status, status, `got ${res.status} ${JSON.stringify(res.error ?? {})}, wanted ${status}`);
  if (code) assert.equal(res.error?.code, code);
  return res.data;
}

async function step(name, fn) {
  const started = Date.now();
  try {
    const value = await fn();
    console.log(`PASS ${name} (${Date.now() - started}ms)`);
    return value;
  } catch (err) {
    failures++;
    console.log(`FAIL ${name}: ${err.message}`);
    return undefined;
  }
}

// Later steps are meaningless without these, so stop instead of cascading.
async function required(name, fn) {
  const value = await step(name, fn);
  if (failures) { console.log('stopping: later steps depend on this one'); process.exit(1); }
  return value;
}

async function put(url, body, headers = {}) {
  const res = await fetch(url, { method: 'PUT', body, headers, signal: AbortSignal.timeout(60_000) });
  assert.ok(res.ok, `storage PUT answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.headers.get('etag');
}

const files = '/api/files';
const uploads = '/api/files/uploads';
const password = `Smoke-${randomUUID()}`;
const newEmail = () => `smoke-${randomUUID()}@example.com`;
const email = newEmail();

await step('GET /health', async () => expect(await call('GET', '/health'), 200));
await required('GET /ready', async () => expect(await call('GET', '/ready'), 200));
await step('GET /api/auth/ping', async () => expect(await call('GET', '/api/auth/ping'), 200));
await required('POST /api/auth/signup', async () => expect(await call('POST', '/api/auth/signup', { body: { email, password } }), 201));
await step('signup rejects a taken email', async () => expect(await call('POST', '/api/auth/signup', { body: { email, password } }), 409, 'EMAIL_TAKEN'));
await step('login rejects a wrong password', async () => expect(await call('POST', '/api/auth/login', { body: { email, password: 'wrong-password' } }), 401, 'INVALID_CREDENTIALS'));
const session = await required('POST /api/auth/login', async () => expect(await call('POST', '/api/auth/login', { body: { email, password } }), 200));
const refreshed = await required('POST /api/auth/refresh', async () => expect(await call('POST', '/api/auth/refresh', { body: { refreshToken: session.refreshToken } }), 200));
await step('refresh rejects a reused token', async () => expect(await call('POST', '/api/auth/refresh', { body: { refreshToken: session.refreshToken } }), 401, 'INVALID_REFRESH_TOKEN'));
const token = refreshed.accessToken;

await step('GET /api/me', async () => assert.equal(expect(await call('GET', '/api/me', { token }), 200).user.email, email));
await step('protected route without a token', async () => expect(await call('GET', files), 401, 'MISSING_TOKEN'));
await step('unknown route', async () => expect(await call('GET', '/nope'), 404, 'NOT_FOUND'));

const init = (filename, contentType, sizeBytes) => call('POST', `${uploads}/init`, { token, body: { filename, contentType, sizeBytes } });
const status = async id => expect(await call('GET', `${uploads}/${id}/status`, { token }), 200);
const list = async () => expect(await call('GET', `${files}?limit=20`, { token }), 200).items;
async function assertDownload(id, expected) {
  const { downloadUrl } = expect(await call('GET', `${files}/${id}/download`, { token }), 200);
  const got = Buffer.from(await (await fetch(downloadUrl)).arrayBuffer());
  assert.ok(got.equals(expected), `downloaded ${got.length} bytes that differ from the ${expected.length} uploaded`);
}

const image = await required('init single upload', async () => {
  const data = expect(await init('smoke.png', 'image/png', PNG.length), 201);
  assert.equal(data.strategy, 'single');
  return data;
});
await step('complete before uploading is refused', async () => expect(await call('POST', `${uploads}/${image.fileId}/complete`, { token, body: {} }), 409, 'UPLOAD_INCOMPLETE'));
await step('PUT to storage, then complete', async () => {
  await put(image.uploadUrl, PNG, { 'content-type': 'image/png' });
  expect(await call('POST', `${uploads}/${image.fileId}/complete`, { token, body: {} }), 200);
});
await step('download returns the same bytes', () => assertDownload(image.fileId, PNG));

const big = randomBytes(6 * 1024 * 1024);
const chunked = await required('init chunked upload', async () => {
  const data = expect(await init('smoke.bin', 'application/octet-stream', big.length), 201);
  assert.equal(data.strategy, 'chunked');
  assert.equal(data.totalParts, 2);
  return data;
});
async function sendPart(n) {
  const path = `${uploads}/${chunked.fileId}/parts/${n}`;
  const { uploadUrl } = expect(await call('GET', path, { token }), 200);
  const etag = await put(uploadUrl, big.subarray((n - 1) * chunked.chunkSizeBytes, n * chunked.chunkSizeBytes));
  expect(await call('POST', path, { token, body: { etag } }), 200);
}
await step('upload and record part 1', () => sendPart(1));
await step('status lists what is left to resume', async () => assert.deepEqual((await status(chunked.fileId)).remainingPartNumbers, [2]));
await step('upload part 2, then complete', async () => {
  await sendPart(2);
  expect(await call('POST', `${uploads}/${chunked.fileId}/complete`, { token, body: {} }), 200);
});
await step('chunked download returns the same bytes', () => assertDownload(chunked.fileId, big));

await step('abort an upload', async () => {
  const { fileId } = expect(await init('abort.bin', 'application/octet-stream', big.length), 201);
  expect(await call('POST', `${uploads}/${fileId}/abort`, { token, body: {} }), 200);
});
await step('GET /api/files lists both files', async () => {
  const ids = (await list()).map(f => f.id).sort();
  assert.deepEqual(ids, [image.fileId, chunked.fileId].sort());
});
await step("another user can't see the file", async () => {
  const other = { email: newEmail(), password };
  expect(await call('POST', '/api/auth/signup', { body: other }), 201);
  const { accessToken } = expect(await call('POST', '/api/auth/login', { body: other }), 200);
  expect(await call('GET', `${files}/${image.fileId}/download`, { token: accessToken }), 404, 'FILE_NOT_FOUND');
});

if (workerWait) {
  await step('worker makes the thumbnail and replica', async () => {
    const deadline = Date.now() + workerWait * 1000;
    for (;;) {
      const f = (await list()).find(x => x.id === image.fileId);
      if (f?.thumbnailUrl && f.replicated) {
        assert.equal((await fetch(f.thumbnailUrl)).status, 200);
        return;
      }
      assert.ok(Date.now() < deadline, `not processed after ${workerWait}s`);
      await new Promise(r => setTimeout(r, 2000));
    }
  });
}

for (const [name, id] of [['single', image.fileId], ['chunked', chunked.fileId]]) {
  await step(`delete the ${name} file`, async () => {
    expect(await call('DELETE', `${files}/${id}`, { token }), 200);
    expect(await call('GET', `${files}/${id}/download`, { token }), 404);
  });
}

console.log(failures ? `\n${failures} step(s) FAILED` : '\nall steps passed');
process.exitCode = failures ? 1 : 0;
