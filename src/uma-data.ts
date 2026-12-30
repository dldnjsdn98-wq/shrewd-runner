/** 인자 공방의 공개 자료(이벤트 결과, 카드 이름) */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildEventIndex, type EventIndex } from '@uma/domain/training';
import type {
  ScenarioEventsFile,
  TrainingEventsCommonFile,
  TrainingEventsFile,
} from '@uma/schema/data';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const UMA = path.join(ROOT, 'vendor/uma');
const DATA = path.join(UMA, 'packages/data/generated');
const read = <T>(p: string): T => JSON.parse(fs.readFileSync(path.join(DATA, p), 'utf8')) as T;
const maybe = <T>(p: string): T | null => (fs.existsSync(path.join(DATA, p)) ? read<T>(p) : null);

export interface Named {
  id: string;
  name: string;
  title: string | null;
  type?: string;
}
export const cards = () => read<{ items: Named[] }>('cards.json').items;
export const supports = () => read<{ items: Named[] }>('supports.json').items;

export interface UmaData {
  events: EventIndex;
  /** 모든 서포트의 이벤트. 편성 밖 서포트의 이벤트가 나왔을 때만 읽는다 */
  allSupports(): EventIndex;
}

export function loadUmaData(trainee: string, deck: readonly string[]): UmaData {
  const file = (kind: string, id: string) =>
    maybe<TrainingEventsFile>(`events/${kind}/${id}.json`);
  const ofSupports = (ids: readonly string[]) =>
    ids.map((id) => ({ id, file: file('support', id) }));
  let all: EventIndex | null = null;
  return {
    events: buildEventIndex({
      supports: ofSupports(deck),
      chara: { id: trainee, file: file('chara', trainee) },
      common: read<TrainingEventsCommonFile>('events/common.json'),
      scenario: read<ScenarioEventsFile>('events/scenario.json').items,
    }),
    allSupports: () => (all ??= buildEventIndex({ supports: ofSupports(supports().map((s) => s.id)) })),
  };
}
