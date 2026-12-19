import type { Config } from '../config.js';
import type { QobuzProvider, QobuzStream, QobuzTrack, Quality } from '../types.js';
import { MonochromeProvider } from './monochrome.js';
import { UpstreamError } from './http.js';

const ISRC_PATTERN = /^[A-Z]{2}[A-Z0-9]{3}\\d{7}$/;
const BASE_URL = 'https://dzr.tabs-vs-spaces.wtf';

export class DeezerFallbackProvider implements QobuzProvider {
  private readonly metadata: QobuzProvider;

  constructor(
    private readonly config: Config,
    metadataProvider?: QobuzProvider,
  ) {
    this.metadata = metadataProvider ?? new MonochromeProvider(config);
  }

  async search(query: string, quality: Quality, atmos: string): Promise<QobuzTrack[]> {
    const tracks = await this.metadata.search(query, quality, atmos);
    // Deezer's resolver accepts an ISRC, not a Monochrome/Qobuz track ID.
    // Exclude entries without a valid recording identifier rather than
    // returning results that can never be played by this source.
    return tracks.flatMap((track) => {
      const isrc = track.isrc?.trim().toUpperCase();
      if (!isrc || !ISRC_PATTERN.test(isrc)) return [];
      return [{ ...track, upstreamId: isrc, isrc }];
    });
  }

  async getStream(trackId: string, quality: Quality, _atmos: string): Promise<QobuzStream | null> {
    const isrc = trackId.trim().toUpperCase();
    if (!ISRC_PATTERN.test(isrc)) return null;

    const format = deezerFormat(quality);
    const url = new URL('/stream/', this.config.deezerBaseUrl ?? BASE_URL);
    url.searchParams.set('isrc', isrc);
    url.searchParams.set('format', format);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.requestTimeoutMs);
    try {
      const response = await fetch(url, {
        method: 'HEAD',
        redirect: 'manual',
        headers: {
          'user-agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0',
          accept: 'application/json',
          origin: 'https://monochrome.tf',
          referer: 'https://monochrome.tf/',
        },
        signal: controller.signal,
      });

      // The upstream's published client treats 405/501 as an inconclusive
      // HEAD probe and still returns the resolver URL for the player to GET.
      if (![200, 206, 302, 307, 405, 501].includes(response.status)) {
        if (response.status === 404) return null;
        const status = response.status === 429 ? 503 : response.status >= 500 ? response.status : 502;
        throw new UpstreamError(status, `Deezer stream resolver returned HTTP ${response.status}`);
      }
    } catch (error) {
      if (error instanceof UpstreamError) throw error;
      if (error instanceof Error && error.name === 'AbortError') {
        throw new UpstreamError(504, 'Deezer stream resolver timed out');
      }
      throw new UpstreamError(502, 'Deezer stream resolver request failed');
    } finally {
      clearTimeout(timeout);
    }

    const codec = format === 'FLAC' ? 'flac' : 'mp3';
    return {
      url: url.toString(),
      format: codec,
      quality: format,
      codec,
      container: codec,
      manifest: 'none',
      encrypted: false,
    };
  }
}

function deezerFormat(quality: Quality): 'FLAC' | 'MP3_320' | 'MP3_128' {
  if (quality === 'LOSSLESS') return 'FLAC';
  return quality === 'HIGH' ? 'MP3_320' : 'MP3_128';
}
