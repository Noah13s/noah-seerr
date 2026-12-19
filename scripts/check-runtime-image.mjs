// Run inside the newly built image with --network none and disposable config.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

async function main() {
  assert.notEqual(
    process.getuid(),
    0,
    'Runtime must use the unprivileged node user'
  );
  for (const path of [
    '/app/src',
    '/app/server',
    '/app/.git',
    '/app/.env',
    '/app/cypress',
  ]) {
    assert.equal(
      fs.existsSync(path),
      false,
      `Unexpected source or secret path: ${path}`
    );
  }
  await import('/app/dist/lib/native-playback-session.cjs');
  const deadline = Date.now() + 60_000;
  let lastError;
  while (Date.now() < deadline) {
    try {
      await new Promise((resolve, reject) => {
        const request = http.get(
          'http://127.0.0.1:5055/api/v1/settings/public',
          (response) => {
            let body = '';
            response.setEncoding('utf8');
            response.on('data', (chunk) => {
              body += chunk;
            });
            response.on('end', () => {
              try {
                assert.equal(response.statusCode, 200);
                assert.equal(typeof JSON.parse(body).initialized, 'boolean');
                resolve();
              } catch (error) {
                reject(error);
              }
            });
            response.on('error', reject);
          }
        );
        request.setTimeout(2000, () =>
          request.destroy(new Error('Public settings deadline'))
        );
        request.on('error', reject);
      });
      process.stdout.write(
        'PASS: non-root production image starts with isolated configuration and contains no source tree\n'
      );
      return;
    } catch (error) {
      lastError = error;
      await delay(500);
    }
  }
  throw lastError || new Error('Production startup deadline exceeded');
}
async function verifyCustomRuntime() {
  const local = 'http://127.0.0.1:5055/api/v1';
  const request = (path, options = {}) =>
    fetch(local + path, { ...options, signal: AbortSignal.timeout(5000) });
  const login = await fetch('http://127.0.0.1:5055/login', {
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(login.status, 200);
  assert.match(login.headers.get('content-type'), /text\/html/);
  const authorize = await request('/admin-tools/authorize');
  assert.equal(authorize.status, 401);
  // A header satisfies the upstream schema's credential check. The mounted
  // administrator guard must then reject the invalid key itself.
  const invalidKey = await request('/admin-tools/authorize', {
    headers: { 'X-Api-Key': 'invalid-smoke-key' },
  });
  assert.equal(invalidKey.status, 403);
  assert.equal((await request('/parties')).status, 401);
  const pairing = await request('/device-pairing/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceName: 'Disposable smoke test' }),
  });
  assert.equal(pairing.status, 201);
  const { code, deviceSecret } = await pairing.json();
  const qr = await request(
    '/device-pairing/qr?code=' + encodeURIComponent(code)
  );
  assert.equal(qr.status, 200);
  assert.match(qr.headers.get('content-type'), /image\/svg\+xml/);
  assert.equal(
    fs.existsSync('/app/dist/lib/device-pairing/qrcode-generator.LICENSE'),
    true
  );
  const cancelled = await request('/device-pairing/cancel', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceSecret }),
  });
  assert.equal(cancelled.status, 204);
  assert.equal(
    JSON.parse(fs.readFileSync('/app/committag.json', 'utf8')).commitTag,
    process.env.COMMIT_TAG
  );
  process.stdout.write(
    'PASS: device pairing, watch party access and admin proxy authorization are present in the image\n'
  );
}

main()
  .then(verifyCustomRuntime)
  .catch((error) => {
    process.stderr.write(`${error.stack || error}\n`);
    process.exitCode = 1;
  });
