/**
 * 서포트가 아닌 이벤트의 표(events/<육성마>.md). 결과는 화면에서 읽지 않고 이 표의 번호를 그대로 누른다.
 * 사람이 고칠 수 있게 마크다운 표로 두고, 다시 만들어도 고친 번호는 남긴다
 */
import { similarity, textKey, type EventIndex } from '@uma/domain/training';
import { bestChoice, givesShrewd } from './choices.ts';

export interface TableRow {
  title: string;
  /** 누를 번호(1부터, 위에서) */
  pick: number;
  shrewd: boolean;
  kind: string;
  /** 선택지 칸 */
  labels: string;
}
/** 하다가 자동으로 더한 줄의 종류 */
export const LEARNED = { support: '편성 밖 서포트', other: '자동 추가' } as const;
export interface EventTable {
  /** 표에 없는 이벤트에서 누를 번호 */
  fallback: number;
  rows: TableRow[];
}

const cell = (s: string) => s.replaceAll('|', '/').replace(/\s+/g, ' ').trim();
const OWNER = { chara: '육성마', common: '공통', scenario: '시나리오' } as const;

const format = (r: TableRow) =>
  `| ${r.pick} | ${r.shrewd ? '★' : ''} | ${cell(r.title)} | ${r.kind} | ${cell(r.labels)} |`;
const isLearned = (r: TableRow) => (Object.values(LEARNED) as string[]).includes(r.kind);

/** 표에 없던 이벤트를 표의 끝에 더한다. 사람이 고친 나머지 글은 그대로 둔다 */
export function addRow(md: string, row: TableRow): string {
  const lines = md.split(/\r?\n/);
  const last = lines.findLastIndex((l) => l.startsWith('|'));
  lines.splice(last + 1, 0, format(row));
  return lines.join('\n');
}

export function writeTable(events: EventIndex, name: string, old: EventTable | null): string {
  const kept = new Map(old?.rows.map((r) => [textKey(r.title), r.pick]));
  const lines: string[] = [];
  const known = new Set<string>();
  for (const { event: e, owner, key } of events.all) {
    if (owner.kind === 'support' || owner.kind === 'shared') continue;
    const options = e.choices.filter((c) => c.kind === 'choice');
    if (options.length < 2) continue;
    known.add(key);
    const best = options.indexOf(e.choices[bestChoice(e)]!) + 1;
    const labels = options.map((c, i) => `${i + 1}. ${cell(c.label ?? '')}`).join(' / ');
    lines.push(
      format({
        pick: kept.get(key) ?? Math.max(1, best),
        shrewd: givesShrewd(e),
        title: e.nameKo,
        kind: OWNER[owner.kind],
        labels,
      }),
    );
  }
  // 하다가 더한 줄은 자료에 없어도 남긴다
  for (const r of old?.rows ?? [])
    if (isLearned(r) && !known.has(textKey(r.title))) lines.push(format(r));
  // 수완가 이벤트를 위에
  lines.sort((a, b) => Number(b.includes('| ★ |')) - Number(a.includes('| ★ |')));
  return [
    `# 이벤트 선택지: ${name}`,
    '',
    '서포트 카드 이벤트가 아닌 이벤트에서 누를 번호예요. `누를 번호`만 고치면 돼요. ★은 수완가를 줄 수 있는 이벤트예요.',
    '',
    `기본 번호: ${old?.fallback ?? 1} (표에 없는 이벤트)`,
    '',
    '| 누를 번호 | 수완가 | 이벤트 | 종류 | 선택지 |',
    '|---|---|---|---|---|',
    ...lines,
    '',
    '출처: 인벤 우마무스메 이벤트 선택지 검색기',
    '',
  ].join('\n');
}

export function parseTable(md: string): EventTable {
  const rows = md.split(/\r?\n/).flatMap((line): TableRow[] => {
    const m = /^\|\s*(\d+)\s*\|([^|]*)\|([^|]+)\|([^|]*)\|([^|]*)/.exec(line);
    return m
      ? [
          {
            pick: Math.max(1, Number(m[1])),
            shrewd: m[2]!.includes('★'),
            title: m[3]!.trim(),
            kind: m[4]!.trim(),
            labels: m[5]!.trim(),
          },
        ]
      : [];
  });
  return { fallback: Math.max(1, Number(/기본 번호:\s*(\d+)/.exec(md)?.[1] ?? 1)), rows };
}

/** 읽은 제목과 가장 비슷한 줄. 비슷한 것이 없으면 null. support = 서포트 이벤트의 줄에서만 찾는다 */
export function lookup(table: EventTable, title: string, support = false): TableRow | null {
  const key = textKey(title);
  if (!key) return null;
  let best: { row: TableRow; score: number } | null = null;
  for (const row of table.rows) {
    if ((row.kind === LEARNED.support) !== support) continue;
    const score = similarity(textKey(row.title), key);
    if (!best || score > best.score) best = { row, score };
  }
  return best && best.score >= 0.65 ? best.row : null;
}
