/** 육성마와 덱: 육성 시작 확인 화면에서 읽거나, 지난번 것을 쓰거나, 이름을 물어 정한다 */
import { similarity } from '@uma/domain/training';
import type { DeckRead, SlotRead, TextLine } from './reader.ts';
import type { Named } from './uma-data.ts';

export interface Deck {
  trainee: string;
  /** 여섯 칸. 모르는 칸은 빈 글자 */
  supports: string[];
}
export interface DeckDeps {
  cards: readonly Named[];
  supports: readonly Named[];
  /** 한 줄 묻기. 물을 수 없으면 null */
  ask: ((question: string) => Promise<string>) | null;
  log(line: string): void;
}

export const label = (x: Named | undefined) => (x ? `${x.title ?? ''} ${x.name}`.trim() : '모름');
const flat = (s: string) => s.replace(/[\s[\]]/g, '').toLowerCase();
export const search = (list: readonly Named[], word: string) => {
  const key = flat(word);
  return key ? list.filter((x) => x.id === key || flat(`${x.title ?? ''}${x.name}`).includes(key)) : [];
};

/** 이름으로 카드 하나를 고른다. 그냥 Enter면 null */
async function pick(d: DeckDeps, list: readonly Named[], what: string): Promise<string | null> {
  for (;;) {
    const word = (await d.ask!(`${what} 이름(모르면 Enter): `)).trim();
    if (!word) return null;
    const found = search(list, word);
    if (found.length === 1) {
      d.log(`  → ${label(found[0])}`);
      return found[0]!.id;
    }
    if (!found.length) {
      d.log('  찾지 못했어요. 이름의 일부만 적어도 돼요');
      continue;
    }
    found.forEach((x, i) => d.log(`  ${i + 1}. ${label(x)}${x.type ? ` (${x.type})` : ''}`));
    const hit = found[Number((await d.ask!('  번호: ')).trim()) - 1];
    if (hit) return hit.id;
  }
}

/** @param screen 시작 화면에서 읽은 것 @param saved 지난번 것 */
export async function resolveDeck(
  d: DeckDeps,
  screen: DeckRead | null,
  saved: Deck | null,
): Promise<Deck> {
  const slots: SlotRead[] = screen
    ? [screen.trainee, ...screen.supports]
    : saved
      ? [saved.trainee, ...saved.supports].map((id) => (id ? { id, sure: true } : null))
      : [];
  while (slots.length < 7) slots.push(null);
  const listOf = (i: number) => (i ? d.supports : d.cards);
  const nameOf = (i: number) => (i ? `서포트 ${i}` : '육성마');
  const show = () =>
    slots.forEach((s, i) => {
      const card = s && listOf(i).find((x) => x.id === s.id);
      d.log(`  ${i}. ${nameOf(i)}: ${label(card ?? undefined)}${s && !s.sure ? ' (확실하지 않음)' : ''}`);
    });

  if (screen || saved) d.log(screen ? '화면에서 읽은 편성이에요' : '지난번 편성이에요');
  else {
    d.log('육성 시작의 최종 확인 화면이 아니라서 편성을 물어볼게요');
    if (d.ask)
      for (let i = 0; i < 7; i++) {
        const id = await pick(d, listOf(i), nameOf(i));
        if (id) slots[i] = { id, sure: true };
      }
  }
  show();
  while (d.ask) {
    const answer = (await d.ask('맞으면 Enter, 고치려면 번호(0~6): ')).trim();
    if (!answer && slots[0]) break;
    const i = answer ? Number(answer) : 0;
    if (!Number.isInteger(i) || i < 0 || i > 6) continue;
    const id = await pick(d, listOf(i), nameOf(i));
    slots[i] = id ? { id, sure: true } : i ? null : slots[0]!;
    show();
  }
  if (!slots[0]) throw new Error('육성마를 알아야 해요. 최종 확인 화면에서 켜거나 이름을 적어 주세요');
  return { trainee: slots[0].id, supports: slots.slice(1).map((s) => s?.id ?? '') };
}

/** 이름 대조용: 글자와 숫자만 남기고 자모로 푼다. 한 글자를 조금 잘못 읽어도 비슷하게 남는다 */
const letters = (s: string | null) => (s ?? '').toLowerCase().replace(/[^가-힣a-z0-9]/g, '').normalize('NFD');
/** 칭호와 이름의 비슷한 정도(0~1)를 더한 값. 이만큼은 되어야 그 육성마로 본다 */
const SAME = 1.2;
const OTHER = 1.5;
const MARGIN = 0.4;

/**
 * 능력 상세의 글자에서 육성마를 확인한다. 'same' = 편성의 육성마, 다른 육성마가 분명하면 그 id, 모르겠으면 null.
 * 같은 우마무스메의 다른 의상은 칭호로 가른다
 */
export function whoIs(lines: readonly TextLine[], cards: readonly Named[], trainee: string): string | null {
  const read = lines.map((l) => letters(l.text)).filter(Boolean);
  const near = (want: string | null) => Math.max(0, ...read.map((r) => similarity(letters(want), r)));
  const score = (c: Named) => near(c.title) + near(c.name);
  const all = cards.map((c) => ({ id: c.id, score: score(c) })).sort((a, b) => b.score - a.score);
  const [top] = all;
  const mine = all.find((c) => c.id === trainee)?.score ?? 0;
  if (!top) return null;
  if (top.score === mine) return mine >= SAME ? 'same' : null;
  return top.score >= OTHER && top.score - mine >= MARGIN ? top.id : null;
}

/**
 * 최종 확인 화면에서 바뀐 칸만 따라간다. 바뀐 것이 없으면 null.
 * 앞에 읽은 화면(before)과 같으면 사람이 고친 것을 그대로 둔다
 */
export function followDeck(deck: Deck, before: DeckRead | null, now: DeckRead): Deck | null {
  const next = (old: string, was: SlotRead | undefined, is: SlotRead | undefined) =>
    is?.sure && is.id !== (was?.id ?? old) ? is.id : old;
  const trainee = next(deck.trainee, before?.trainee, now.trainee);
  const supports = now.supports.map((s, i) => next(deck.supports[i] ?? '', before?.supports[i], s));
  const same = trainee === deck.trainee && supports.every((id, i) => id === (deck.supports[i] ?? ''));
  return same ? null : { trainee, supports };
}
