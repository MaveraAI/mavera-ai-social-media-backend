// Reads a finished video's length from the file itself (MP4 and MOV), so a managed video is charged for its real
// length when it's marked ready. Only the small boxes that hold the length are downloaded, with Range requests:
// the top-level box headers, then the "moov" box. Anything it can't read returns null (the browser's reading of the
// length is used instead).

const MAX_MOOV_BYTES = 16 * 1024 * 1024;
const MAX_BOXES = 64;

const u32 = (b: Uint8Array, at: number) => ((b[at]! << 24) >>> 0) + (b[at + 1]! << 16) + (b[at + 2]! << 8) + b[at + 3]!;
const u64 = (b: Uint8Array, at: number) => u32(b, at) * 2 ** 32 + u32(b, at + 4);
const type4 = (b: Uint8Array, at: number) => String.fromCharCode(b[at]!, b[at + 1]!, b[at + 2]!, b[at + 3]!);

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

/** Bytes start..end (inclusive) of the file. Throws if the server ignores Range past the first bytes. */
async function range(url: string, start: number, end: number, fetcher: Fetcher): Promise<Uint8Array> {
  const res = await fetcher(url, { headers: { Range: `bytes=${start}-${end}` }, signal: AbortSignal.timeout(20_000), redirect: 'follow' });
  if (res.status !== 206 && !(res.status === 200 && start === 0)) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`Range request failed (${res.status})`);
  }
  const want = end - start + 1;
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const parts: Uint8Array[] = [];
  let got = 0;
  while (got < want) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    parts.push(value);
    got += value.length;
  }
  await reader.cancel().catch(() => undefined);
  const out = new Uint8Array(Math.min(got, want));
  let at = 0;
  for (const p of parts) {
    const take = Math.min(p.length, out.length - at);
    out.set(p.subarray(0, take), at);
    at += take;
    if (at >= out.length) break;
  }
  return out;
}

/** The length in seconds from an "mvhd" box inside a moov box's bytes (children start at `from`). */
export function mvhdSeconds(moov: Uint8Array, from = 8): number | null {
  let p = from;
  while (p + 8 <= moov.length) {
    const size = u32(moov, p);
    if (type4(moov, p + 4) === 'mvhd') {
      const v1 = moov[p + 8] === 1;
      if (p + (v1 ? 40 : 32) > moov.length) return null;
      const timescale = u32(moov, p + (v1 ? 28 : 20));
      const duration = v1 ? u64(moov, p + 32) : u32(moov, p + 24);
      return timescale ? duration / timescale : null;
    }
    if (size < 8) return null;
    p += size;
  }
  return null;
}

/** The video's length in seconds, or null if it can't be read (not MP4/MOV, no Range support, unreachable). */
export async function videoDuration(url: string, fetcher: Fetcher = fetch): Promise<number | null> {
  try {
    if (!/^https:\/\//i.test(url)) return null;
    let offset = 0;
    for (let i = 0; i < MAX_BOXES; i++) {
      const head = await range(url, offset, offset + 15, fetcher);
      if (head.length < 8) return null;
      let size = u32(head, 0);
      let header = 8;
      if (size === 1) {
        if (head.length < 16) return null;
        size = u64(head, 8);
        header = 16;
      }
      const type = type4(head, 4);
      if (type === 'moov') {
        const length = size === 0 ? MAX_MOOV_BYTES : Math.min(size, MAX_MOOV_BYTES);
        const seconds = mvhdSeconds(await range(url, offset, offset + length - 1, fetcher), header);
        return seconds && seconds > 0 && seconds < 6 * 3600 ? seconds : null;
      }
      if (size === 0 || size < header) return null;
      offset += size;
    }
    return null;
  } catch (error) {
    console.warn('[video-duration] Could not read the video length', error instanceof Error ? error.message : error);
    return null;
  }
}
