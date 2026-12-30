/** 육성마와 덱: 육성 시작 확인 화면에서 읽거나, 지난번 것을 쓰거나, 이름을 물어 정한다 */
import type { DeckRead, SlotRead } from './reader.ts';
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
