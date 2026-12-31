import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { pdfAssetFiles, pdfAssets } from './pdf-assets.mjs';

test('resolves PDF.js legacy browser builds and excludes quickjs', () => {
  const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const files = pdfAssetFiles();

  assert.equal(files.get('pdf.min.mjs'), join(root, 'legacy', 'build', 'pdf.min.mjs'));
  assert.equal(files.get('pdf.worker.min.mjs'), join(root, 'legacy', 'build', 'pdf.worker.min.mjs'));
  assert.equal(files.get('LICENSE'), join(root, 'LICENSE'));
  for (const key of files.keys()) {
    assert.equal(key.toLowerCase().includes('quickjs'), false, `unexpected quickjs asset: ${key}`);
  }

  const emitted = new Map();
  const plugin = pdfAssets();
  plugin.generateBundle.call({
    emitFile(asset) {
      emitted.set(asset.fileName, asset.source);
    },
  });

  assert.deepEqual(emitted.get('pdfjs/pdf.min.mjs'), readFileSync(join(root, 'legacy', 'build', 'pdf.min.mjs')));
  assert.deepEqual(emitted.get('pdfjs/pdf.worker.min.mjs'), readFileSync(join(root, 'legacy', 'build', 'pdf.worker.min.mjs')));

  let middleware;
  plugin.configureServer({
    middlewares: {
      use(prefix, handler) {
        assert.equal(prefix, '/pdfjs');
        middleware = handler;
      },
    },
  });
  assert.equal(typeof middleware, 'function');

  const headers = new Map();
  let body;
  middleware(
    { url: '/pdf.worker.min.mjs?v=1' },
    {
      setHeader(name, value) { headers.set(name, value); },
      end(data) { body = data; },
    },
    () => assert.fail('should serve pdf.worker.min.mjs'),
  );
  assert.equal(headers.get('Content-Type'), 'application/javascript');
  assert.deepEqual(body, readFileSync(join(root, 'legacy', 'build', 'pdf.worker.min.mjs')));
});
