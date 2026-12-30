/** 무엇을 누를지. 화면도 기기도 모르는 순수 함수다 */
import {
  choiceOnScreen,
  matchEventTitle,
  similarity,
  textKey,
  type EventIndex,
} from '@uma/domain/training';
import { bestChoice, SHREWD } from './choices.ts';
import { LEARNED, lookup, type EventTable, type TableRow } from './event-table.ts';
import type { EventScreen, MenuScreen } from './reader.ts';
import type { UmaData } from './uma-data.ts';

export const STATS = ['스피드', '스태미나', '파워', '근성', '지능'] as const;

export type MenuRead = Pick<MenuScreen, 'gains' | 'failRate' | 'partners' | 'extras'>;

/**
 * 우정도 80 미만인 서포트 수. 게이지는 80부터 주황이다: 길이는 어긋날 수 있어 색으로 본다.
 * 표시가 없는 얼굴은 덱에 없는 인물이고, 친구 카드는 초록(60)이면 외출이 열린다
 */
export const toBond = (m: MenuRead): number =>
  (m.partners ?? []).filter(
    (p) =>
      p.type !== 'none' &&
      (p.bond === 0 || p.band === 'blue' || (p.band === 'green' && p.type !== 'friend')),
  ).length;

/**
 * 할 훈련: 우정도 80 미만인 서포트가 많은 것 → 실패율이 낮은 것 → 상승량이 큰 것.
 * 실패율이 높거나 못 읽은 훈련은 뺀다. 남는 것이 없으면 null
 */
export function chooseTraining(
  menus: ReadonlyMap<number, MenuRead>,
  maxFail: number,
): number | null {
  const rank = [...menus]
    .filter(([, m]) => m.failRate !== null && m.failRate <= maxFail)
    .map(([i, m]) => ({
      i,
      keys: [toBond(m), -m.failRate!, m.gains.reduce<number>((n, g) => n + (g ?? 0), 0)],
    }))
    .sort((a, b) => b.keys.map((k, j) => k - a.keys[j]!).find((d) => d) ?? a.i - b.i);
  return rank[0]?.i ?? null;
}

/** 우정도 80 이상인 서포트 수 */
export const bondedCount = (menus: Iterable<MenuRead>): number =>
  [...menus]
    .flatMap((m) => m.partners ?? [])
    .filter((p) => p.band === 'orange' || p.band === 'max').length;

const TYPES = ['speed', 'stamina', 'power', 'guts', 'wit'] as const;
/** 우정 트레이닝이 되는 서포트 수: 우정도 80부터, 제 훈련에 있을 때. 무지개 테두리는 깜빡여서 게이지로 본다 */
export const friendships = (m: MenuRead, stat: number): number =>
  (m.partners ?? []).filter(
    (p) => p.type === TYPES[stat] && (p.band === 'orange' || p.band === 'max'),
  ).length;

/**
 * 우정 트레이닝 고르기: 우정 2명 이상이거나, 우정 1명에 다른 사람이 others명 이상(덱에 없어도 센다).
 * 우정이 많은 것 → 사람이 많은 것 → 상승량이 큰 것. 없으면 null
 */
export function chooseFriendship(
  menus: ReadonlyMap<number, MenuRead>,
  maxFail: number,
  others: number,
): number | null {
  const rank = [...menus]
    .filter(([, m]) => m.failRate !== null && m.failRate <= maxFail)
    .map(([i, m]) => {
      const people = (m.partners?.length ?? 0) + m.extras;
      return { i, people, friends: friendships(m, i), gain: m.gains.reduce<number>((n, g) => n + (g ?? 0), 0) };
    })
    .filter((x) => x.friends >= 2 || (x.friends === 1 && x.people - 1 >= others))
    .sort((a, b) => b.friends - a.friends || b.people - a.people || b.gain - a.gain || a.i - b.i);
  return rank[0]?.i ?? null;
}

export interface EventPick {
  /** 누를 선택지(0부터) */
  index: number;
  why: string;
  /** 표에 더할 줄 */
  learn?: TableRow;
}

/** 육성마의 수완가 이벤트인지. near = 제목이 비슷한데 확실하지 않음 */
export function shrewdEvent(s: EventScreen, table: EventTable): 'yes' | 'near' | 'no' {
  if (s.band !== 'chara') return 'no';
  if (lookup(table, s.title)?.shrewd) return 'yes';
  const key = textKey(s.title);
  const near = table.rows.some((r) => r.shrewd && similarity(textKey(r.title), key) >= 0.4);
  return near ? 'near' : 'no';
}

/** 화면의 선택지에서 자료가 권하는 것의 자리. 연속 이벤트는 제목이 같을 수 있어 글자로 확인된 것만 쓴다 */
function fromData(title: string, labels: string[], events: EventIndex): number | null {
  for (const { id, score } of matchEventTitle(events, title)) {
    const event = events.byId(id);
    if (event?.owner.kind !== 'support') continue;
    const at = choiceOnScreen(
      event,
      { choices: labels, sure: score >= SURE_TITLE },
      bestChoice(event.event),
    );
    if (at !== null && at < labels.length) return at;
  }
  return byOrder(title, labels, events);
}

/** 거의 같은 제목 */
const SURE_TITLE = 0.9;
/**
 * 자료의 선택지 문구가 게임과 다를 때: 제목이 확실하고 선택지 수가 같으면 자료의 순서를 믿는다.
 * 제목이 같은 이벤트들이 다른 것을 권하거나, 문구 하나라도 다른 자리에 있으면 쓰지 않는다
 */
function byOrder(title: string, labels: string[], events: EventIndex): number | null {
  const picks = new Set<number>();
  for (const { id, score } of matchEventTitle(events, title)) {
    const event = events.byId(id);
    if (event?.owner.kind !== 'support' || score < SURE_TITLE) continue;
    const all = event.event.choices;
    const options = all.filter((c) => c.kind === 'choice');
    if (options.length !== labels.length) return null;
    const moved = labels.some((l, at) =>
      options.some((c, i) => i !== at && similarity(textKey(c.label ?? ''), textKey(l)) >= 0.7),
    );
    if (moved) return null;
    picks.add(options.indexOf(all[bestChoice(event.event)]!));
  }
  const [only] = picks;
  return picks.size === 1 && only! >= 0 ? only! : null;
}
/** 아이콘을 글자로 잘못 읽은 앞뒤의 한두 글자를 뗀다 */
const tidy = (s: string) => s.replace(/^[^가-힣『「(]{1,2}\s+/, '').replace(/\s+[^가-힣]{1,2}$/, '');

/**
 * 편성한 서포트의 이벤트는 화면의 선택지를 읽어 고르고, 나머지는 표의 번호를 그대로 쓴다.
 * 표에도 없으면 자동으로 고르고 `learn`에 담는다: 다음부터는 표에서 바로 고른다
 */
export async function chooseEvent(
  s: EventScreen,
  table: EventTable,
  data: UmaData,
): Promise<EventPick> {
  const count = s.choices.length;
  const support = s.band === 'support';
  if (support && matchEventTitle(data.events, s.title).some((m) => isSupport(data.events, m.id))) {
    const at = fromData(s.title, await s.readLabels(), data.events);
    return at === null
      ? { index: Math.min(table.fallback, count) - 1, why: '선택지를 못 읽어 기본 번호' }
      : { index: at, why: '우정도' };
  }
  const row = lookup(table, s.title, support);
  if (row)
    return row.pick <= count
      ? { index: row.pick - 1, why: '표' }
      : { index: 0, why: `표의 ${row.pick}번이 화면에 없어 1번` };

  const labels = await s.readLabels();
  const at = support ? fromData(s.title, labels, data.allSupports()) : null;
  const index = at ?? Math.min(table.fallback, count) - 1;
  const title = tidy(s.title);
  // 제목을 못 읽었거나 수완가 이벤트일 수 있으면 적지 않는다: 틀린 줄이 남으면 다음에도 틀린다
  const clear = /[가-힣]{2}/.test(title) && shrewdEvent(s, table) === 'no';
  return {
    index,
    why: at === null ? '표에 없어 기본 번호' : '편성 밖 서포트, 우정도',
    ...(clear && {
      learn: {
        pick: index + 1,
        shrewd: false,
        title,
        kind: support ? LEARNED.support : LEARNED.other,
        labels: labels.map((l, i) => `${i + 1}. ${l}`).join(' / '),
      },
    }),
  };
}
const isSupport = (events: EventIndex, id: string) => events.byId(id)?.owner.kind === 'support';

/** 글에서 '수완가'와 가장 비슷한 곳의 비슷한 정도(0~1) */
function shrewdness(read: string): number {
  const text = read.replace(/[^가-힣]/g, '');
  const jamo = (s: string) => s.normalize('NFD');
  let best = 0;
  for (let i = 0; i + SHREWD.length <= text.length; i++)
    best = Math.max(best, similarity(jamo(text.slice(i, i + SHREWD.length)), jamo(SHREWD)));
  return best;
}
/** 글에 '수완가'가 있는지. 한 글자쯤 잘못 읽어도 알아본다 */
export const saysShrewd = (read: string): boolean => shrewdness(read) >= 0.8;
/** 컨디션 이름이 '수완가'를 많이 잘못 읽은 것일 수 있는지. 그러면 없다고 하지 않는다 */
export const maybeShrewd = (name: string): boolean => shrewdness(name) >= 0.6;
