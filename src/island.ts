/**
 * 무인도 시나리오에서만 쓰는 표시 읽기: 섬 특훈 단추 위의 '우정 N명'과 메인 화면의 건설 진척도.
 * 본보기 그림(720x1150)과 크기가 다른 화면에서는 없는 것으로 본다
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  colorDistance,
  cropRgba,
  meanColor,
  regionSignature,
  signatureDiff,
  type Rect,
} from '@uma/vision';
import { decode, type Pixels, type Point } from './device.ts';

/** 트레이닝 화면의 섬 특훈 단추 */
export const ISLAND: Point = [0.866, 0.839];
/** 본보기에서 '우정'과 숫자의 자리(px) */
const WORD: Rect = { x: 588, y: 887, width: 30, height: 19 };
const DIGIT: Rect = { x: 625, y: 880, width: 15, height: 26 };
/** 표시가 위아래로 흔들리는 폭(px) */
const SWAY = 9;
/** '우정'이 있으면 21 이하, 없으면 58 이상(기록 실측) */
const WORD_MAX = 35;
/** 같은 숫자면 8 이하(기록 실측), 다른 숫자는 40 이상 */
const DIGIT_MAX = 20;
/** 건설 진척도의 '대호평' 글자 */
const PLAN: Rect = { x: 44, y: 191, width: 72, height: 30 };
const PLAN_MAX = 20;

/** 섬 특훈 단추 왼쪽의 바다 색. 특훈권이 없으면 어둡고(39,115,162) 잠겼으면 회색이다(기록 66장 실측) */
const SEA: Rect = { x: 582, y: 965, width: 10, height: 16 };
const SEA_COLOR = [55, 165, 232] as const;
const SEA_MAX = 35;

export interface IslandReader {
  /** 트레이닝 화면에서 섬 특훈을 고를 수 있는지(특훈권이 있는지) */
  ticket(px: Pixels): boolean;
  /** 트레이닝 화면의 '우정 N명'. 0 = 표시 없음, 3 = 세 명 이상 */
  friends(px: Pixels): 0 | 1 | 2 | 3;
  /** 메인 화면의 건설 진척도가 '대호평 예감'인지 */
  onTrack(px: Pixels): boolean;
}

const sign = (px: Pixels, r: Rect, dy = 0) =>
  regionSignature(cropRgba(px, { ...r, y: r.y + dy }), 32, 16);

export async function loadIsland(dir: string): Promise<IslandReader> {
  const load = (name: string) => decode(fs.readFileSync(path.join(dir, name)));
  if (!fs.existsSync(path.join(dir, '우정1명.png'))) 
    return { ticket: () => false, friends: () => 0, onTrack: () => false };
  const [one, two, plan] = await Promise.all(['우정1명.png', '우정2명.png', '대호평예감.png'].map(load));
  const sized = (px: Pixels) => px.width === one!.width && px.height === one!.height;
  const word = sign(one!, WORD);
  const find = (px: Pixels) => {
    let best = { dy: 0, diff: Infinity };
    for (let dy = -SWAY; dy <= SWAY; dy++) {
      const diff = signatureDiff(sign(px, WORD, dy), word);
      if (diff < best.diff) best = { dy, diff };
    }
    return best;
  };
  const digits = [one!, two!].map((px) => sign(px, DIGIT, find(px).dy));
  const good = sign(plan!, PLAN);
  return {
    ticket: (px) => sized(px) && colorDistance(meanColor(cropRgba(px, SEA)), SEA_COLOR) <= SEA_MAX,
    friends(px) {
      if (!sized(px)) return 0;
      const { dy, diff } = find(px);
      if (diff > WORD_MAX) return 0;
      const digit = sign(px, DIGIT, dy);
      const at = digits.findIndex((d) => signatureDiff(digit, d) <= DIGIT_MAX);
      return at === 0 ? 1 : at === 1 ? 2 : 3;
    },
    onTrack(px) {
      if (!sized(px)) return false;
      // 화면에 따라 옆으로도 4px 밀린다. 맞으면 9 이하, 아니면 28 이상(기록 실측)
      for (let dx = -6; dx <= 6; dx++)
        for (let dy = -SWAY; dy <= SWAY; dy++)
          if (signatureDiff(sign(px, { ...PLAN, x: PLAN.x + dx }, dy), good) <= PLAN_MAX) return true;
      return false;
    },
  };
}
