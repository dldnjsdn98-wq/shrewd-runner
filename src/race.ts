/** 레이스 목록 화면에서 맨 위(게임이 추천해 골라 둔 레이스)의 적성 표시를 본다 */
import { cropRgba, meanColor } from '@uma/vision';
import type { Pixels, Point } from './device.ts';

/** 맨 위 레이스의 경기장·거리 앞에 붙는 ☆ */
const STARS: readonly Point[] = [
  [0.7806, 0.6087],
  [0.7806, 0.6339],
];
/** ☆는 반짝여도 빨강이 파랑보다 90 이상 세다. 레이스가 없으면 0(기록 9장 실측) */
const YELLOW = 60;
/** 레이스 목록의 '돌아간다' */
export const LIST_BACK: Point = [0.11, 0.962];

/** 맨 위 레이스의 경기장과 거리가 모두 적성에 맞는지 */
export const raceFits = (px: Pixels): boolean =>
  STARS.every(([x, y]) => {
    const size = Math.max(1, Math.round(px.width * 0.011));
    const [r, , b] = meanColor(
      cropRgba(px, {
        x: Math.round(x * px.width - size / 2),
        y: Math.round(y * px.height - size / 2),
        width: size,
        height: size,
      }),
    );
    return r! - b! >= YELLOW;
  });
