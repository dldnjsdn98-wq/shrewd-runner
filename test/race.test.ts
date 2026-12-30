import path from 'node:path';
import sharp from 'sharp';
import { expect, it } from 'vitest';
import { decode } from '../src/device.ts';
import { raceFits } from '../src/race.ts';

const open = async (name: string, svg = '') =>
  decode(
    await sharp(path.join(import.meta.dirname, `../screens/${name}.png`))
      .composite([{ input: Buffer.from(`<svg width="720" height="1150">${svg}</svg>`) }])
      .png()
      .toBuffer(),
  );
/** 거리의 ☆를 표시 바탕색으로 지운다 */
const NO_STAR = '<rect x="548" y="716" width="28" height="26" fill="#fffbdc"/>';

it('맨 위 레이스에 적성 ☆가 둘 다 있을 때만 맞는다', async () => {
  expect(raceFits(await open('레이스목록'))).toBe(true);
  expect(raceFits(await open('레이스목록', NO_STAR))).toBe(false);
  expect(raceFits(await open('레이스없음'))).toBe(false);
});
