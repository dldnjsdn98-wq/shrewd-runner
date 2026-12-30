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
  /** tap으로 창이 닫힌 뒤 이어서 한 번 더 누를 자리(예: 훈련을 취소하고 섬 특훈 고르기) */
  then?: Point;
  /**
   * 섬 특훈 화면: 특훈권을 쓰기로 정하지 않았는데 열렸으면 tap 대신 누를 자리(훈련 고르기).
   * 특훈을 한 번 쓰면 다음 턴부터 트레이닝이 이 화면으로 열린다
   */
  skip?: Point;
  /** 레이스 목록: 목표 레이스 날이 아니면 맨 위 레이스가 적성에 맞을 때만 tap을 누르고, 아니면 돌아간다 */
  raceList?: boolean;
  /** 섬 특훈권이 만료된다는 창(레이스·휴식·외출). tap으로 취소하고 이번 턴에 섬 특훈을 한다 */
  useTicket?: boolean;
  /**
   * 외출 화면. friend = 친구(터커 브라인)를 고르는 창, list = 친구가 없는 창, confirm = 외출 확인.
   * 친구와 갈 때만 tap을 누르고, 아니면 cancel을 눌러 휴식한다
   */
  outing?: 'friend' | 'list' | 'confirm';
  /**
   * 알람 시계로 하는 컨티뉴. result = 1착이 아닌 레이스 결과, confirm = 알람 시계를 쓰는 확인 창.
   * 정한 개수를 다 썼으면 tap 대신 cancel(다음, 취소)을 누른다
   */
  clock?: 'result' | 'confirm';
  cancel?: Point;
  /** 나갈 레이스가 없는 레이스 목록. 돌아가서 휴식이나 외출을 한다 */
  noRace?: boolean;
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
      if (![...r.look, ...r.tap, ...(r.then ?? []), ...(r.skip ?? []), ...(r.cancel ?? [])].every((v) => v >= 0 && v <= 1) || r.look[2] * r.look[3] < 0.002)
        throw new Error(`screens.json "${r.name}": 자리는 0~1이고 look은 화면의 0.2%보다 커야 해요`);
      if ((r.outing || r.clock) && !r.cancel) throw new Error(`screens.json "${r.name}": outing과 clock에는 cancel이 필요해요`);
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
