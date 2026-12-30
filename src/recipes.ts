/**
 * 화면 등록표(screens/screens.json): 인식기가 모르는 화면(레이스 진행, 육성 포기, 다시 시작)에서 누를 자리.
 * 캡처와 `look` 자리의 그림이 같을 때만 `tap`을 누른다
 */
import fs from 'node:fs';
import path from 'node:path';
import { cropRgba, regionSignature, signatureDiff, signatureMaxDiff } from '@uma/vision';
import { decode, type Pixels, type Point } from './device.ts';

export type Phase = 'train' | 'quit' | 'start';
export interface RecipeEntry {
  name: string;
  /** train = 육성 중, quit = 포기하는 중, start = 다시 시작하는 중 */
  when: Phase;
  image: string;
  /** 견줄 자리(화면 비율 x, y, 폭, 높이). 이 화면에만 있는 글자나 단추를 고른다 */
  look: readonly [number, number, number, number];
  tap: Point;
}
export interface Recipe extends RecipeEntry {
  matches(px: Pixels): boolean;
}

const MEAN = 8;
const MAX = 45;

export async function loadRecipes(dir: string): Promise<Recipe[]> {
  const file = path.join(dir, 'screens.json');
  if (!fs.existsSync(file)) return [];
  const list = JSON.parse(fs.readFileSync(file, 'utf8')) as RecipeEntry[];
  return Promise.all(
    list.map(async (r): Promise<Recipe> => {
      if (!['train', 'quit', 'start'].includes(r.when))
        throw new Error(`screens.json "${r.name}": when은 train, quit, start 가운데 하나예요`);
      if (![...r.look, ...r.tap].every((v) => v >= 0 && v <= 1) || r.look[2] * r.look[3] < 0.002)
        throw new Error(`screens.json "${r.name}": 자리는 0~1이고 look은 화면의 0.2%보다 커야 해요`);
      const want = await decode(fs.readFileSync(path.join(dir, r.image)));
      const sign = (px: Pixels) =>
        regionSignature(
          cropRgba(px, {
            x: Math.floor(r.look[0] * px.width),
            y: Math.floor(r.look[1] * px.height),
            width: Math.max(1, Math.floor(r.look[2] * px.width)),
            height: Math.max(1, Math.floor(r.look[3] * px.height)),
          }),
          32,
          16,
        );
      const wanted = sign(want);
      return {
        ...r,
        matches(px) {
          if (px.width !== want.width || px.height !== want.height) return false;
          const now = sign(px);
          return signatureDiff(now, wanted) <= MEAN && signatureMaxDiff(now, wanted) <= MAX;
        },
      };
    }),
  );
}
