import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { decode } from '../src/device.ts';
import { loadIsland } from '../src/island.ts';

const DIR = path.join(import.meta.dirname, '../screens');
const file = (name: string) => path.join(DIR, `${name}.png`);
const island = await loadIsland(DIR);
const open = async (name: string, svg = '') =>
  decode(
    await sharp(file(name))
      .composite([{ input: Buffer.from(`<svg width="720" height="1150">${svg}</svg>`) }])
      .png()
      .toBuffer(),
  );

describe('섬 특훈의 우정 표시', () => {
  it('실제 화면의 1명과 2명을 읽는다', async () => {
    expect(island.friends(await open('우정1명'))).toBe(1);
    expect(island.friends(await open('우정2명'))).toBe(2);
  });
  it.each(['3', '4', '5'])('%s명은 3명 이상으로 읽는다', async (n) => {
    const px = await open(
      '우정1명',
      `<rect x="621" y="883" width="22" height="22" fill="#9ab4fb"/><text x="632" y="903" font-size="29" font-weight="900" text-anchor="middle" stroke="#5a1fd0" stroke-width="5" paint-order="stroke" fill="white">${n}</text>`,
    );
    expect(island.friends(px)).toBe(3);
  });
  it('표시가 없으면 0이다', async () => {
    const px = await open('우정1명', '<rect x="560" y="860" width="140" height="60" fill="#6cc850"/>');
    expect(island.friends(px)).toBe(0);
  });
  it('특훈권이 있을 때만 단추가 밝다', async () => {
    expect(island.ticket(await open('우정1명'))).toBe(true);
    const cover = (color: string) =>
      open('우정1명', `<rect x="575" y="918" width="92" height="96" fill="${color}"/>`);
    expect(island.ticket(await cover('rgb(39,115,162)'))).toBe(false);
    expect(island.ticket(await cover('rgb(87,87,87)'))).toBe(false);
  });
});

it("건설 진척도가 '대호평 예감'일 때만 맞는다", async () => {
  expect(island.onTrack(await open('대호평예감'))).toBe(true);
  expect(island.onTrack(await open('괜찮은느낌'))).toBe(false);
});
