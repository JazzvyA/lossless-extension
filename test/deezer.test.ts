import test from 'node:test';
import assert from 'node:assert/strict';
import type { Config } from '../src/config.js';
import type { QobuzProvider, QobuzTrack } from '../src/types.js';
import { DeezerFallbackProvider } from '../src/providers/deezer.js';

const config = {
  requestTimeoutMs: 1000,
  deezerBaseUrl: 'https://dzr.tabs-vs-spaces.wtf',
} as Config;

function metadataProvider(tracks: QobuzTrack[]): QobuzProvider {
  return {
    async search() { return tracks; },
    async getStream() { return null; },
  };
}

test('Deezer search uses Monochrome metadata and keeps only tracks with valid ISRCs', async () => {
  const provider = new DeezerFallbackProvider(config, metadataProvider([
    { upstreamId: 'mono-1', title: 'Song', isrc: 'usrc17607839' },
    { upstreamId: 'mono-2', title: 'No ISRC' },
    { upstreamId: 'mono-3', title: 'Invalid ISRC', isrc: 'not-an-isrc' },
  ]));

  const tracks = await provider.search('song', 'LOSSLESS', 'auto');
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].upstreamId, 'USRC17607839');
  assert.equal(tracks[0].isrc, 'USRC17607839');
  assert.equal(tracks[0].title, 'Song');
});

test('Deezer stream resolver uses ISRC, FLAC format and Monochrome headers', async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl = '';
  let requestedHeaders: Headers | undefined;
  try {
    globalThis.fetch = (async (input, init) => {
      requestedUrl = String(input);
      requestedHeaders = new Headers(init?.headers);
      return new Response(null, { status: 302, headers: { location: 'https://cdn.example/song.flac' } });
    }) as typeof fetch;

    const provider = new DeezerFallbackProvider(config, metadataProvider([]));
    const stream = await provider.getStream('USRC17607839', 'LOSSLESS', 'auto');

    assert.ok(stream);
    const url = new URL(requestedUrl);
    assert.equal(url.pathname, '/stream/');
    assert.equal(url.searchParams.get('isrc'), 'USRC17607839');
    assert.equal(url.searchParams.get('format'), 'FLAC');
    assert.equal(requestedHeaders?.get('origin'), 'https://monochrome.tf');
    assert.equal(requestedHeaders?.get('referer'), 'https://monochrome.tf/');
    assert.equal(stream.format, 'flac');
    assert.equal(stream.url, requestedUrl);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Deezer stream resolver maps HIGH and LOW to supported formats', async () => {
  const originalFetch = globalThis.fetch;
  const formats: string[] = [];
  try {
    globalThis.fetch = (async (input) => {
      formats.push(new URL(String(input)).searchParams.get('format') ?? '');
      return new Response(null, { status: 200 });
    }) as typeof fetch;

    const provider = new DeezerFallbackProvider(config, metadataProvider([]));
    await provider.getStream('USRC17607839', 'HIGH', 'auto');
    await provider.getStream('USRC17607839', 'LOW', 'auto');
    assert.deepEqual(formats, ['MP3_320', 'MP3_128']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Deezer rejects malformed ISRCs and treats resolver 404 as unavailable', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response(null, { status: 404 })) as typeof fetch;
    const provider = new DeezerFallbackProvider(config, metadataProvider([]));
    assert.equal(await provider.getStream('not-an-isrc', 'LOSSLESS', 'auto'), null);
    assert.equal(await provider.getStream('USRC17607839', 'LOSSLESS', 'auto'), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
