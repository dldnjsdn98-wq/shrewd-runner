/** 화면 찍기: 원본을 압축해 받은 것이 PNG와 같은 그림인지 */
import { gzipSync } from 'node:zlib';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { decode, screenshot } from '../src/device.ts';

const [W, H] = [900, 1440];
const pixels = Buffer.alloc(W * H * 4);
for (let i = 0; i < W * H; i++) {
  pixels[i * 4] = (i * 7) % 256;
  pixels[i * 4 + 1] = (i % W) % 256;
  pixels[i * 4 + 2] = Math.floor(i / W) % 256;
  pixels[i * 4 + 3] = 255;
}
const png = await sharp(pixels, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
const raw = (size: number, format = 1) => {
  const head = Buffer.alloc(size);
  [W, H, format].forEach((v, i) => head.writeUInt32LE(v, i * 4));
  return gzipSync(Buffer.concat([head, pixels]));
};
/** 가짜 adb. 원본을 달라고 하면 first를 준다 */
const fake = (first: Buffer) => {
  const calls: string[] = [];
  return {
    calls,
    take: screenshot(async (...args) => {
      const png_ = args.includes('-p');
      calls.push(png_ ? 'png' : 'raw');
      return png_ ? png : first;
    }),
  };
};

describe('화면 찍기', () => {
  it.each([12, 16])('원본(머리 %d바이트)을 PNG와 똑같은 그림으로 푼다', async (size) => {
    const { take, calls } = fake(raw(size));
    const [a, b] = [await take(), await decode(png)];
    expect([a.width, a.height, a.full]).toEqual([720, 1152, [W, H]]);
    expect(Buffer.compare(Buffer.from(a.data), Buffer.from(b.data))).toBe(0);
    expect(calls).toEqual(['raw']);
  });

  it.each([
    ['압축이 안 되는 기기', Buffer.from('gzip: not found')],
    ['색 형식이 다름', raw(16, 4)],
    ['중간에 잘림', raw(16).subarray(0, 5000)],
  ])('원본이 이상하면 PNG로 찍는다: %s', async (_, first) => {
    const { take, calls } = fake(first);
    for (let i = 0; i < 5; i++) expect((await take()).width).toBe(720);
    // 세 번 이상하면 더는 묻지 않는다
    expect(calls.filter((x) => x === 'raw')).toHaveLength(3);
    expect(calls.filter((x) => x === 'png')).toHaveLength(5);
  });
});
