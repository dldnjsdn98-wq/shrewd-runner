/** 선택지 점수: 수완가 → 우정도 → 해로운 상태 피하기 → 연속 이벤트 잇기 → 체력·의욕 → 스탯·Pt. 앞에서 갈리면 뒤는 보지 않는다 */
import { BAD_STATUSES } from '@uma/domain/training';
import type { EventChoice, EventReward, TrainingEvent } from '@uma/schema/data';

export const SHREWD = '수완가';
const gives = (r: EventReward) => r.type === 'status' && r.gain && r.nameKo === SHREWD;
export const givesShrewd = (e: TrainingEvent) =>
  e.choices.some((c) => c.outcomes.some((o) => o.rewards.some(gives)));

/** 확률로 받는 이득은 세지 않고, 확률로 받는 손해는 센다 */
const amount = (r: { value: number; max?: number | undefined; random?: true | undefined }) =>
  r.random ? Math.min(0, r.value) : r.value;

/** 결과가 갈리면 가장 나쁜 쪽으로 센다 */
const worst = (c: EventChoice, of: (r: EventReward) => number) =>
  c.outcomes.length
    ? Math.min(...c.outcomes.map((o) => o.rewards.reduce((n, r) => n + of(r), 0)))
    : 0;

function score(c: EventChoice): number[] {
  const all = c.outcomes.flatMap((o) => o.rewards);
  const sure =
    c.outcomes.length > 0 &&
    c.outcomes.every((o) => o.rewards.some((r) => gives(r) && !('random' in r)));
  const harm = all.some(
    (r) => r.type === 'status' && r.gain && BAD_STATUSES.has(r.nameKo),
  );
  return [
    sure ? 2 : all.some(gives) ? 1 : 0,
    worst(c, (r) => (r.type === 'bond' ? amount(r) * (r.count ?? 1) : 0)),
    harm ? -1 : 0,
    all.some((r) => r.type === 'chainEnd') ? -1 : 0,
    worst(c, (r) => (r.type === 'energy' ? amount(r) : r.type === 'mood' ? amount(r) * 10 : 0)),
    worst(c, (r) => (r.type === 'stat' || r.type === 'skillPt' ? amount(r) : 0)),
  ];
}

/** 고를 선택지(자료의 순서, 0부터). 같으면 위의 것 */
export function bestChoice(e: TrainingEvent): number {
  let best = 0;
  let top: number[] | null = null;
  e.choices.forEach((c, i) => {
    if (c.kind !== 'choice') return;
    const now = score(c);
    const diff = top ? now.map((v, k) => v - top![k]!).find((d) => d !== 0) : 1;
    if ((diff ?? 0) > 0) [best, top] = [i, now];
  });
  return best;
}
