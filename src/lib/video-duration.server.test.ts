import { describe, expect, it } from 'vitest';
import { mvhdSeconds, videoDuration } from './video-duration.server';

const box = (type: string, body: Uint8Array) => {
  const out = new Uint8Array(8 + body.length);
  new DataView(out.buffer).setUint32(0, out.length);
  out.set([...type].map((c) => c.charCodeAt(0)), 4);
  out.set(body, 8);
  return out;
};
/** A version 0 mvhd: timescale and duration. */
const mvhd = (timescale: number, duration: number) => {
  const body = new Uint8Array(100);
  const v = new DataView(body.buffer);
  v.setUint32(12, timescale);
  v.setUint32(16, duration);
  return box('mvhd', body);
};
const join = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
/** A server that answers Range requests from these bytes, counting how much it sent. */
function server(file: Uint8Array) {
  const stats = { bytes: 0 };
  const fetcher = async (_url: string, init: RequestInit) => {
    const [, a, b] = /bytes=(\d+)-(\d+)/.exec((init.headers as Record<string, string>)['Range']!)!;
    const part = file.slice(Number(a), Math.min(Number(b) + 1, file.length));
    stats.bytes += part.length;
    return new Response(part, { status: 206 });
  };
  return { fetcher, stats };
}

describe('video length from the file', () => {
  it('reads the length from the moov box, with moov first (fast start)', async () => {
    const file = join(box('ftyp', new Uint8Array(16)), box('moov', mvhd(1000, 23_200)), box('mdat', new Uint8Array(5000)));
    expect(await videoDuration('https://files.example/a.mp4', server(file).fetcher)).toBeCloseTo(23.2);
  });

  it('skips the video data to find moov at the end, without downloading it', async () => {
    const file = join(box('ftyp', new Uint8Array(16)), box('mdat', new Uint8Array(200_000)), box('moov', join(box('udta', new Uint8Array(10)), mvhd(600, 4_800))));
    const { fetcher, stats } = server(file);
    expect(await videoDuration('https://files.example/b.mov', fetcher)).toBe(8);
    expect(stats.bytes).toBeLessThan(1000);
  });

  it("returns null for files it can't read", async () => {
    expect(await videoDuration('https://files.example/c.webm', server(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0])).fetcher)).toBeNull();
    expect(await videoDuration('http://files.example/d.mp4', server(new Uint8Array()).fetcher)).toBeNull();
    expect(await videoDuration('https://files.example/e.mp4', async () => { throw new Error('offline'); })).toBeNull();
    expect(mvhdSeconds(box('moov', new Uint8Array(4)))).toBeNull();
  });
});
