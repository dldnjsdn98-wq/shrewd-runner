import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { chooseLimits, type Config } from '../src/config.ts';
import type { Device, Point } from '../src/device.ts';
import { parseTable } from '../src/event-table.ts';
import { ISLAND } from '../src/island.ts';
import { LIST_BACK } from '../src/race.ts';
import type { DeckRead, EventScreen, MainScreen, MenuScreen, Reader, Screen } from '../src/reader.ts';
import type { Recipe } from '../src/recipes.ts';
import { fileRunLog, parseLog } from '../src/run-log.ts';
import { runLoop, type RunnerDeps } from '../src/runner.ts';
import { followDeck, type Deck } from '../src/deck.ts';
import { cards, loadUmaData } from '../src/uma-data.ts';

const TABLE = parseTable('기본 번호: 1\n| 2 | ★ | 포기할 수 없는 건! | 육성마 | |\n| 2 | | 댄스 레슨 | 육성마 | |');
const DATA = loadUmaData('110901', []);
const DECK: Deck = { trainee: '110901', supports: ['', '', '', '', '', ''] };
const nameLines = (id: string) => {
  const c = cards().find((x) => x.id === id)!;
  return [{ text: c.title!, at: [0.6, 0.12] as Point }, { text: c.name, at: [0.6, 0.15] as Point }];
};
const REST: Point = [0.1, 0.1];
const TRAINING: Point = [0.2, 0.1];
const RACE: Point = [0.3, 0.1];
const MENU: Point = [0.4, 0.1];
const DETAIL: Point = [0.7, 0.1];
const CONDITION: Point = [0.25, 0.2];
const OUTING: Point = [0.45, 0.2];
const BACK: Point = [0.5, 0.1];
const NEXT: Point = [0.6, 0.1];
const BUTTONS: Point[] = [0, 1, 2, 3, 4].map((i) => [0.1 * i, 0.9]);
const CHOICES: Point[] = [
  [0.5, 0.5],
  [0.5, 0.6],
];
const same = (a: Point, b: Point) => a[0] === b[0] && a[1] === b[1];

interface Plan {
  /** 수완가 이벤트가 뜨는 턴. 없으면 안 뜬다 */
  event?: number;
  got?: boolean;
  /** 처음부터 수완가가 있음 */
  owned?: boolean;
  /** 이벤트에서만 '수완가'가 보임 */
  onlyHeard?: boolean;
}

/** 게임 흉내: 턴이 흐르고, 누른 자리에 따라 화면이 바뀐다 */
function game(plans: Plan[], o: { fail?: number; energy?: () => number; startTurn?: number; blank?: boolean; spill?: boolean; friendly?: (turn: number) => { friends: number; extras: number }; trainee?: string } = {}) {
  let no = 0;
  let turn = o.startTurn ?? 1;
  let screen: 'main' | 'menu' | 'choice' | 'result' | 'quit' | 'start' | 'race' | 'detail' = 'main';
  let selected = 0;
  let tab = false;
  /** 능력 상세를 연 횟수. 첫 번째는 켜고 확인하는 것이다 */
  let opened = 0;
  let owned = !!plans[0]?.owned;
  let time = 0;
  const done: string[] = [];
  const friendly = o.friendly ?? (() => ({ friends: 2, extras: 0 }));
  const endTurn = () => {
    turn++;
    screen = plans[no]?.event === turn ? 'choice' : 'main';
  };
  const main = (): MainScreen => ({
    kind: 'main',
    dateText: null,
    turn,
    energy: o.energy?.() ?? 80,
    raceDay: turn === 12,
    buttons: { rest: REST, training: TRAINING, race: RACE, menu: MENU, detail: DETAIL, outing: OUTING },
  });
  const menu = (): MenuScreen => ({
    kind: 'menu',
    selected,
    gains: [10, 0, 0, 0, 0],
    failRate: o.fail ?? 0,
    // 근성에 서포트가 가장 많다. 데뷔전 뒤에는 근성에서 우정 트레이닝이 된다
    partners: [
      ...Array.from({ length: selected === 3 ? 3 : 1 }, () => ({ type: 'speed' as const, bond: 20, band: 'blue' as const, hint: false })),
      ...Array.from({ length: selected === 3 && turn > 12 ? friendly(turn).friends : 0 }, () => ({ type: 'guts' as const, bond: 100, band: 'max' as const, hint: false })),
    ].slice(turn > 12 && o.friendly ? (selected === 3 ? 3 : 1) : 0),
    extras: turn > 12 && selected === 3 ? friendly(turn).extras : 0,
    buttons: BUTTONS,
    back: BACK,
  });
  const event = (choices: Point[], dialog: string): EventScreen => ({
    kind: 'event',
    band: 'chara',
    title: '포기할 수 없는 건!',
    choices,
    readLabels: async () => ['가나다라', '마바사아'],
    dialog,
    next: NEXT,
  });
  const read = (): Screen => {
    if (screen === 'main') return main();
    if (screen === 'menu') return menu();
    if (screen === 'choice') return event(CHOICES, '');
    if (screen === 'result')
      return event([], plans[no]!.onlyHeard ? '「수안가」를 얻었다' : '의욕이 올랐다');
    if (screen === 'start') return { kind: 'start', start: [0.7, 0.9] };
    return { kind: 'unknown' };
  };
  const device: Device = {
    capture: async () => ({ width: 1, height: 1, data: new Uint8ClampedArray(4) }),
    notify: async () => undefined,
    async back() {
      if (screen === 'detail') screen = 'main';
    },
    async tap(p) {
      if (screen === 'main') {
        if (same(p, REST)) done.push('휴식');
        if (same(p, OUTING)) done.push('외출');
        if (same(p, REST) || same(p, OUTING)) endTurn();
        else if (same(p, TRAINING)) [screen, selected] = ['menu', 0];
        else if (same(p, RACE)) screen = 'race';
        else if (same(p, MENU)) screen = 'quit';
        else if (same(p, DETAIL)) [screen, tab, opened] = ['detail', false, opened + 1];
      } else if (screen === 'menu') {
        const i = BUTTONS.findIndex((b) => same(b, p));
        if (same(p, BACK)) screen = 'main';
        else if (i === selected) {
          done.push(`훈련${i}`);
          endTurn();
        } else if (i >= 0) selected = i;
      } else if (screen === 'choice') {
        done.push(`선택${CHOICES.findIndex((c) => same(c, p)) + 1}`);
        screen = 'result';
        owned = !!plans[no]!.got;
      } else if (screen === 'result') {
        // spill: 대화를 넘기는 탭이 메인의 트레이닝까지 닿는다
        if (o.spill) [screen, selected] = ['menu', 3];
        else screen = 'main';
      } else if (screen === 'detail') tab ||= same(p, CONDITION);
      else if (screen === 'race') {
        if (same(p, LIST_BACK)) screen = 'main';
        else {
          done.push('출전');
          endTurn();
        }
      }
      else if (screen === 'quit') {
        done.push('포기');
        screen = 'start';
      } else if (screen === 'start') {
        done.push('시작');
        no++;
        owned = false;
        turn = 1;
        screen = 'main';
      }
    },
  };
  const reader: Reader = {
    read: async () => read(),
    deck: async () => null,
    text: async (_px, _scale, part) =>
      part?.[0] === 0
        ? nameLines(o.trainee ?? DECK.trainee)
        : [{ text: '컨디션', at: CONDITION }],
    conditions: async () => (!tab || (o.blank && opened > 1) ? null : owned ? ['행운 체질', '수완가'] : ['행운 체질']),
    dispose: async () => undefined,
  };
  const recipe = (name: string, when: Recipe['when'], on: string): Recipe => ({
    name,
    when,
    image: '',
    look: [0, 0, 1, 1],
    tap: [0.9, 0.9],
    matches: () => screen === on,
  });
  return {
    done,
    device,
    reader,
    recipes: [recipe('레이스 진행', 'train', 'race'), recipe('육성 포기', 'quit', 'quit')],
    island: { ticket: () => false, friends: (): 0 | 1 | 2 | 3 => 0, onTrack: () => true },
    raceFits: () => true,
    sleep: async (ms: number) => void (time += ms),
    now: () => (time += 100),
    show: (s: typeof screen) => void (screen = s),
  };
}

const CONFIG: Config = {
  adb: 'adb',
  serial: null,
  practice: false,
  maxRuns: 3,
  maxClocks: 0,
  lastTurn: 24,
  restBelow: 50,
  maxFailRate: 10,
  notifyUrl: null,
};
function play(g: ReturnType<typeof game>, over: Partial<Config> = {}, dir = tmp(), none: boolean | null = true, deps: Partial<RunnerDeps> = {}) {
  const runLog = fileRunLog(dir);
  const out = runLoop({
    ...g,
    config: { ...CONFIG, ...over },
    deck: DECK,
    deckSeen: null,
    cards: cards(),
    load: () => ({ table: TABLE, data: DATA }),
    ...deps,
    learn: () => undefined,
    confirm: async () => {
      g.done.push('확인');
      return none;
    },
    runLog,
    log: runLog.note,
  });
  return out.then((o) => ({ ...o, rows: rows(dir), dir }));
}
/** 켜고 능력 상세를 확인하는 두 번(상세, 컨디션)을 뺀 나머지 */
const afterCheck = (taps: Point[]) => {
  expect(taps.slice(0, 2)).toEqual([DETAIL, CONDITION]);
  return taps.slice(2);
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'shrewd-test-'));
const rows = (dir: string) => {
  const f = path.join(dir, '회차기록.md');
  return fs.existsSync(f) ? parseLog(fs.readFileSync(f, 'utf8')) : [];
};

describe('회차', () => {
  it('안 뜨면 다시 육성하고, 얻으면 멈추고 기록한다', async () => {
    const g = game([{}, { event: 8, got: true }]);
    const r = await play(g);
    expect(r.kind).toBe('got');
    expect(r.rows.map((x) => x.result)).toEqual(['이벤트 미등장', '이벤트 등장, 획득']);
    expect(r.rows[0]!.time).toMatch(/^0:\d\d:\d\d$/);
    expect(g.done.filter((x) => x === '포기')).toHaveLength(1);
    expect(g.done.at(-1)).toBe('선택2');
    // 서포트가 가장 많은 근성만 한다
    expect(new Set(g.done.filter((x) => x.startsWith('훈련')))).toEqual(new Set(['훈련3']));
    const md = fs.readFileSync(path.join(r.dir, '회차기록.md'), 'utf8');
    expect(md).toContain('총 2회');
    expect(md).toContain('이벤트 미등장 1회');
  });

  it('상세에 없으면 처음 한 번만 확인받고 실패로 적은 뒤 다시 육성한다', async () => {
    const g = game([{ event: 8 }, { event: 6 }, { event: 5, got: true }]);
    const r = await play(g);
    expect(r.rows.map((x) => x.result)).toEqual([
      '이벤트 등장, 획득 실패',
      '이벤트 등장, 획득 실패',
      '이벤트 등장, 획득',
    ]);
    expect(g.done.filter((x) => x === '확인')).toHaveLength(1);
  });

  it.each([
    [true, 'got', '이벤트 등장, 획득'],
    [false, 'limit', '이벤트 등장, 획득 실패'],
  ] as const)("'컨디션' 대신 '상태 | 스킬' 탭인 상세도 읽는다(수완가 %s)", async (got, kind, result) => {
    const g = game([{ event: 8, got }]);
    const { text } = g.reader;
    g.reader.text = async (px) => [
      { text: '성장률', at: [0.1, 0.1] },
      { text: '스 킬', at: [1 - CONDITION[0], CONDITION[1]] },
      ...(await text(px)).filter((l) => l.text !== '컨디션'),
    ];
    const r = await play(g, { maxRuns: 1 });
    expect([r.kind, r.rows[0]!.result]).toEqual([kind, result]);
  });

  it('사람이 있다고 하면 획득으로 적고 포기하지 않는다', async () => {
    const g = game([{ event: 8 }]);
    const r = await play(g, {}, tmp(), false);
    expect([r.kind, r.rows[0]!.result]).toEqual(['got', '이벤트 등장, 획득']);
    expect(g.done).not.toContain('포기');
  });

  it.each([
    ['물을 수 없음', { event: 8 }, false, null],
    ['이벤트와 상세가 다름', { event: 8, onlyHeard: true }, false, true],
    ['상세에서 컨디션을 못 찾음', { event: 8, got: true }, true, true],
  ] as const)('확실하지 않으면 포기하지 않는다: %s', async (_, plan, blank, none) => {
    const g = game([plan], { blank });
    const r = await play(g, {}, tmp(), none);
    expect([r.kind, r.rows[0]!.result]).toEqual(['check', '확인 필요']);
    expect(g.done).not.toContain('포기');
  });

  it('제목을 못 읽은 육성마 이벤트가 있었으면 포기하기 전에 상세를 확인한다', async () => {
    const g = game([{ event: 8, got: true }]);
    const { read } = g.reader;
    g.reader.read = async (px) => {
      const s = await read(px);
      return s.kind === 'event' ? { ...s, title: '※* 、' } : s;
    };
    const r = await play(g, { maxRuns: 1 });
    expect([r.kind, r.rows[0]!.result]).toEqual(['got', '이벤트 등장, 획득']);
  });

  it('정한 횟수에서 멈추고 마지막 육성은 포기하지 않는다', async () => {
    const g = game([{}, {}, {}, {}]);
    const r = await play(g, { maxRuns: 2 });
    expect(r.kind).toBe('limit');
    expect(r.rows).toHaveLength(2);
    expect(g.done.filter((x) => x === '포기')).toHaveLength(1);
  });

  it.each([
    ['수완가 이벤트에서 못 얻음', { event: 8 }],
    ['이벤트가 안 뜸', {}],
  ] as const)('다 돌고 멈춘 뒤 다시 켜면 그 육성을 바로 포기하고 새로 시작한다: %s', async (_, plan) => {
    const g = game([plan, { event: 3, got: true }]);
    const first = await play(g, { maxRuns: 1 });
    expect(first.kind).toBe('limit');
    expect(g.done).not.toContain('포기');
    const before = g.done.length;
    const again = await play(g, { maxRuns: 1 }, first.dir);
    expect(again.kind).toBe('got');
    expect(g.done.slice(before, before + 2)).toEqual(['포기', '시작']);
    expect(again.rows).toHaveLength(2);
    expect(again.rows[0]).toEqual(first.rows[0]);
  });

  it('다 돌고 멈춘 뒤 사람이 새로 시작한 육성은 포기하지 않는다', async () => {
    const first = await play(game([{ event: 8 }]), { maxRuns: 1 });
    const g = game([{ event: 5, got: true }], { startTurn: 3 });
    const again = await play(g, {}, first.dir);
    expect(again.kind).toBe('got');
    expect(g.done).not.toContain('포기');
  });

  it('한 일을 회차마다 다른 파일에 적고, 다시 켜면 이어서 적는다', async () => {
    const g = game([{ event: 8 }, { event: 6 }, { event: 5, got: true }]);
    const { dir } = await play(g, { maxRuns: 2 });
    await play(g, { maxRuns: 1 }, dir);
    const [a, b, c] = [1, 2, 3].map((n) => fs.readFileSync(path.join(dir, `${n}회차.md`), 'utf8'));
    expect(a).toContain('1회차 · ');
    expect(a).toContain('메뉴 열기(육성 포기)');
    expect(a).not.toContain('2회차');
    expect(b).toContain('육성 시작(이번 실행 2번째)');
    expect(b).toContain('2회차 · ');
    // 다시 켠 뒤의 포기까지 2회차다
    expect(b).toContain('수완가가 없던 육성이라 포기해요');
    expect(b!.match(/^## /gm)).toHaveLength(2);
    expect(c).toContain('1턴: 트레이닝');
    expect(c).toContain('이벤트 등장, 획득');
    expect(fs.existsSync(path.join(dir, '4회차.md'))).toBe(false);
  });

  it.each([
    ['0개면 컨티뉴하지 않는다', 0, 0, ['다음']],
    ['정한 개수까지만 쓴다', 2, 0, ['사용', '사용', '다음']],
    ['다시 켜도 앞에서 쓴 것을 센다', 2, 1, ['사용', '다음']],
  ])('알람 시계: %s', async (_, maxClocks, used, want) => {
    const g = game([{}], { startTurn: 12 });
    const race = g.recipes[0]!;
    const go: Point = [0.31, 0.92];
    const next: Point = [0.69, 0.92];
    let window: 'result' | 'confirm' | null = null;
    let lost = false;
    g.recipes.unshift(
      { ...race, name: '결과', clock: 'result', tap: go, cancel: next, matches: () => window === 'result' },
      { ...race, name: '확인', clock: 'confirm', tap: next, cancel: go, matches: () => window === 'confirm' },
    );
    const { tap } = g.device;
    const seen: string[] = [];
    g.device.tap = async (p) => {
      if (window === 'result') {
        if (same(p, go)) window = 'confirm';
        else {
          seen.push('다음');
          window = null;
          await tap(p);
        }
      } else if (window === 'confirm') {
        if (same(p, next)) seen.push('사용');
        window = 'result';
      } else if (!lost && same(p, race.tap) && race.matches({} as never)) [window, lost] = ['result', true];
      else await tap(p);
    };
    const dir = tmp();
    if (used)
      fileRunLog(dir).save({ startedAt: '2026-12-30T00:00:00.000Z', ms: 0, turn: 12, shown: false, unsure: false, clocks: used });
    await play(g, { maxRuns: 1, maxClocks }, dir);
    expect(seen).toEqual(want);
  });

  it('고른 훈련이 화면에 늦게 바뀌어도 두 번 눌러 훈련하지 않는다', async () => {
    const g = game([{ event: 5, got: true }]);
    const { read } = g.reader;
    const { tap } = g.device;
    let shown = 0;
    let late = 0;
    g.device.tap = async (p) => {
      late = 2;
      await tap(p);
    };
    g.reader.read = async (px) => {
      const s = await read(px);
      if (s.kind !== 'menu') {
        shown = 0;
        return s;
      }
      if (s.selected === shown || late-- > 0) return { ...s, selected: shown };
      shown = s.selected;
      return s;
    };
    const r = await play(g, { maxRuns: 1 });
    expect(r.kind).toBe('got');
    expect(new Set(g.done.filter((x) => x.startsWith('훈련')))).toEqual(new Set(['훈련3']));
  });

  it.each([
    ['수완가를 많이 잘못 읽은 것 같음', ['행운 체질', '수윈카']],
    ['이름 하나를 못 읽음', null],
  ] as const)('컨디션 이름이 확실하지 않으면 없다고 하지 않는다: %s', async (_, names) => {
    const g = game([{ event: 8, got: true }]);
    const { conditions } = g.reader;
    g.reader.conditions = async (...a) => (g.done.includes('선택2') ? names && [...names] : conditions(...a));
    const r = await play(g);
    expect([r.kind, r.rows[0]!.result]).toEqual(['check', '확인 필요']);
    expect(g.done).not.toContain('포기');
  });

  it('켤 때 회차 수와 알람 시계 개수를 고른다', async () => {
    const answers = ['0', '다섯', '5', ''];
    const c = await chooseLimits(async () => answers.shift()!, { ...CONFIG, maxClocks: 4 });
    expect([c.maxRuns, c.maxClocks]).toEqual([5, 4]);
  });

  it('포기 화면이 등록되지 않았으면 누르지 않고 멈춘다', async () => {
    const g = game([{}, {}]);
    g.recipes.pop();
    const r = await play(g);
    expect(r.kind).toBe('stopped');
    expect(g.done).not.toContain('포기');
  });

  it('중간부터 켠 육성은 놓쳤을 수 있어 기한이 지나면 상세를 본다', async () => {
    const r = await play(game([{}], { startTurn: 10 }), { maxRuns: 1 });
    expect([r.kind, r.rows[0]!.result]).toEqual(['limit', '이벤트 미등장']);
  });

  it('하던 회차 없이 홈에서 켜면 등록한 시작 화면을 따라간다', async () => {
    const g = game([{}, { event: 3, got: true }]);
    // 흉내: 'quit' 화면을 홈으로 쓴다. 누르면 시작 화면이 나온다
    g.show('quit');
    g.recipes.push({ ...g.recipes[1]!, name: '홈', when: 'start' });
    const r = await play(g);
    expect(r.kind).toBe('got');
    expect(g.done.slice(0, 2)).toEqual(['포기', '시작']);
  });

  it('시작 화면에서 켜면 육성을 시작한다', async () => {
    const g = game([{}, { event: 3, got: true }]);
    g.show('start');
    const r = await play(g);
    expect(r.kind).toBe('got');
    expect(g.done[0]).toBe('시작');
  });
});

describe('켜고 확인하기', () => {
  const STEEL = '109701';
  const deckRead = (trainee: string, supports: string[] = []): DeckRead => ({
    trainee: { id: trainee, sure: true },
    supports: supports.map((id) => ({ id, sure: true })),
  });

  it('수완가를 얻고 멈춘 육성에서 다시 켜면 키우지 않고 알린다. 회차는 늘지 않는다', async () => {
    const g = game([{ event: 8, got: true }]);
    const first = await play(g);
    const before = g.done.length;
    g.show('main');
    const again = await play(g, {}, first.dir);
    expect(again).toMatchObject({ kind: 'got', message: expect.stringContaining('이미 수완가가 있는') });
    expect(g.done).toHaveLength(before);
    expect(again.rows).toEqual(first.rows);
  });

  it('멈춘 회차에서 사람이 수완가를 얻었으면 그 회차에 획득으로 적는다', async () => {
    const dir = tmp();
    fileRunLog(dir).save({ startedAt: '2026-12-30T00:00:00.000Z', ms: 0, turn: 5, shown: false, unsure: false, trainee: DECK.trainee });
    const r = await play(game([{ owned: true }], { startTurn: 7 }), {}, dir);
    expect(r.kind).toBe('got');
    expect(r.rows.map((x) => x.result)).toEqual(['이벤트 등장, 획득']);
  });

  it('획득 실패로 적은 육성에 수완가가 있으면 포기하지 않는다', async () => {
    const g = game([{ owned: true }], { startTurn: 8 });
    const dir = tmp();
    const log = fileRunLog(dir);
    log.finish({ startedAt: '2026-12-30T00:00:00.000Z', ms: 0, turn: 8, shown: true, unsure: false }, 'missed');
    const r = await play(g, {}, dir);
    expect(r).toMatchObject({ kind: 'got', message: expect.stringContaining('고쳐 주세요') });
    expect(g.done).not.toContain('포기');
  });

  it('육성마가 편성과 다르면 그 육성마의 표로 바꾼다', async () => {
    const g = game([{ event: 8, got: true }], { trainee: STEEL });
    const loads: string[] = [];
    const load = (d: Deck) => (loads.push(d.trainee), { table: TABLE, data: DATA });
    const r = await play(g, {}, tmp(), true, { load });
    expect(r.kind).toBe('got');
    expect(loads).toEqual([DECK.trainee, STEEL]);
  });

  it('다른 육성마의 끝난 회차와 턴이 같아도 포기하지 않는다', async () => {
    const dir = tmp();
    fileRunLog(dir).finish({ startedAt: '2026-12-30T00:00:00.000Z', ms: 0, turn: 8, shown: true, unsure: false, trainee: DECK.trainee }, 'missed');
    const g = game([{ event: 10, got: true }], { startTurn: 8, trainee: STEEL });
    const r = await play(g, {}, dir);
    expect(r.kind).toBe('got');
    expect(g.done).not.toContain('포기');
  });

  it('바뀐 육성마에 수완가 이벤트가 없으면 아무것도 하지 않고 멈춘다', async () => {
    const g = game([{}], { trainee: STEEL });
    const load = (d: Deck) => (d.trainee === STEEL ? null : { table: TABLE, data: DATA });
    const r = await play(g, {}, tmp(), true, { load });
    expect(r).toMatchObject({ kind: 'stopped', message: expect.stringContaining('스틸 인 러브') });
    expect(g.done).toEqual([]);
  });

  it.each([[true, 'got'], [false, 'stopped'], [null, 'stopped']] as const)('이름을 못 읽으면 물어본다: %s', async (yes, kind) => {
    const g = game([{ event: 3, got: true }]);
    const { text } = g.reader;
    g.reader.text = async (px, scale, part) => (part?.[0] === 0 ? [] : text(px, scale, part));
    expect((await play(g, {}, tmp(), yes)).kind).toBe(kind);
  });

  it('최종 확인에서 바뀐 편성을 따라가고, 수완가 이벤트가 없으면 TP를 쓰기 전에 멈춘다', async () => {
    for (const none of [false, true]) {
      const g = game([{}, { event: 3, got: true }], { trainee: STEEL });
      g.show('start');
      g.reader.deck = async () => deckRead(STEEL, ['30194', '', '', '', '', '']);
      const loads: Deck[] = [];
      const load = (d: Deck) => {
        loads.push(d);
        return none && d.trainee === STEEL ? null : { table: TABLE, data: DATA };
      };
      const r = await play(g, {}, tmp(), true, { load });
      expect(r.kind).toBe(none ? 'stopped' : 'got');
      expect(g.done.includes('시작')).toBe(!none);
      expect(loads.at(-1)).toEqual({ trainee: STEEL, supports: ['30194', '', '', '', '', ''] });
    }
  });

  it('그림으로 확실하지 않은 육성마는 이름을 처음 한 번만 확인한다', async () => {
    const g = game([{}, {}, {}, { event: 3, got: true }]);
    g.show('start');
    g.reader.deck = async () => ({ trainee: { id: DECK.trainee, sure: false }, supports: [] });
    const { text } = g.reader;
    let names = 0;
    g.reader.text = async (px, scale, part) => (part?.[0] === 0 && names++, text(px, scale, part));
    expect((await play(g)).kind).toBe('got');
    expect(names).toBe(1);
  });

  it('사람이 고친 편성은 화면을 다시 읽어도 그대로 둔다', async () => {
    const read = deckRead(STEEL, ['1', '2', '3', '4', '5', '6']);
    const mine: Deck = { trainee: DECK.trainee, supports: ['1', '2', '9', '4', '5', ''] };
    expect(followDeck(mine, read, read)).toBeNull();
    const later = { ...read, supports: read.supports.map((s, i) => (i === 4 ? { id: '7', sure: true } : i ? s : { id: '8', sure: false })) };
    expect(followDeck(mine, read, later)).toEqual({ ...mine, supports: ['1', '2', '9', '4', '7', ''] });
  });
});

describe('안전장치', () => {
  it('모르는 화면이 이어지면 멈추고, 다시 켜면 같은 회차로 잇는다', async () => {
    const g = game([{ event: 20, got: true }]);
    const race = g.recipes.shift()!;
    const first = await play(g);
    expect(first.kind).toBe('stopped');
    expect(first.rows).toHaveLength(0);
    g.recipes.unshift(race);
    const second = await play(g, {}, first.dir);
    expect(second.kind).toBe('got');
    expect(second.rows).toHaveLength(1);
  });

  it('이벤트 뒤에 메인을 건너뛰면 앞 턴의 훈련으로 누르지 않는다', async () => {
    const g = game([{ event: 8 }], { spill: true });
    await play(g, { maxRuns: 1 });
    expect(g.done.slice(g.done.indexOf('선택2') + 1)).toEqual(['확인']);
  });

  it.each([
    ['우정 2명', { friends: 2, extras: 0 }, true, true],
    ['우정 1명 + 아무나 3명', { friends: 1, extras: 3 }, true, true],
    ['우정 1명 + 아무나 2명', { friends: 1, extras: 2 }, true, false],
    ['섬 포인트가 위험할 때 우정 1명 + 아무나 1명', { friends: 1, extras: 1 }, false, true],
    ['섬 포인트가 위험해도 우정 1명뿐', { friends: 1, extras: 0 }, false, false],
    ['우정 없이 5명', { friends: 0, extras: 5 }, false, false],
  ] as const)('데뷔전 뒤 훈련: %s', async (_, team, onTrack, trains) => {
    const g = game([{}], { startTurn: 21, friendly: () => team });
    g.island.onTrack = () => onTrack;
    const taps: Point[] = [];
    const { tap } = g.device;
    g.device.tap = async (p) => {
      taps.push(p);
      await tap(p);
    };
    const r = await play(g, { maxRuns: 1 });
    expect(g.done.includes('훈련3')).toBe(trains);
    expect(taps.some((p) => same(p, RACE))).toBe(!trains);
    expect(r.kind).toBe('limit');
  });

  it.each([
    ['적성에 맞으면 2턴까지 이어서 나간다', true, 80, ['출전', '출전', '훈련3', '출전', '출전']],
    ['적성에 안 맞으면 우정도를 올리는 훈련을 한다', false, 80, Array(5).fill('훈련3')],
    ['적성에 안 맞고 체력이 50 이하면 외출한다', false, 50, Array(5).fill('외출')],
  ] as const)('우정 트레이닝이 없을 때 레이스가 %s', async (_, fits, energy, want) => {
    const g = game([{}], { startTurn: 13, energy: () => energy, friendly: () => ({ friends: 0, extras: 2 }) });
    // 근성에 우정도 80 미만이 가장 많다
    const { read } = g.reader;
    g.reader.read = async (px) => {
      const s = await read(px);
      if (s.kind !== 'menu' || s.selected !== 3) return s;
      return { ...s, partners: [{ type: 'speed', bond: 20, band: 'blue', hint: false }] };
    };
    g.recipes[0] = { ...g.recipes[0]!, raceList: true };
    g.raceFits = () => fits;
    const r = await play(g, { maxRuns: 1 });
    expect(r.kind).toBe('limit');
    expect(g.done.slice(0, 5)).toEqual(want);
  });

  it.each([
    ['친구가 있으면 외출한다', ['friend', 'confirm'], '외출함'],
    ['친구 없이 확인 창이 뜨면 취소하고 쉰다', ['confirm'], '휴식'],
    ['고르는 창에 친구가 없으면 취소하고 쉰다', ['list'], '휴식'],
    ['친구를 눌러도 그대로면 취소하고 쉰다', ['friend', 'friend', 'friend', 'friend'], '휴식'],
  ] as const)('데뷔전 뒤 체력이 낮을 때 %s', async (_, windows, want) => {
    const g = game([{}], { startTurn: 13, energy: () => 40, friendly: () => ({ friends: 0, extras: 2 }) });
    g.recipes[0] = { ...g.recipes[0]!, noRace: true, tap: LIST_BACK };
    const cancel: Point = [0.31, 0.65];
    const ok: Point = [0.71, 0.65];
    let left: string[] = [];
    let taken = false;
    for (const outing of ['friend', 'list', 'confirm'] as const)
      g.recipes.push({ ...g.recipes[0]!, noRace: false, name: outing, outing, cancel, tap: ok, matches: () => left[0] === outing });
    const { tap } = g.device;
    const seen: string[] = [];
    g.device.tap = async (p) => {
      if (left.length) {
        if (same(p, cancel)) left = [];
        else if (left.length > 1) left.shift();
        else {
          left = [];
          taken = true;
          seen.push('외출함');
          await tap(OUTING);
        }
      } else if (same(p, OUTING) && !taken) left = [...windows];
      else {
        const before = g.done.length;
        await tap(p);
        if (g.done.length > before) seen.push(g.done.at(-1)!);
      }
    };
    await play(g, { maxRuns: 1 });
    expect(seen[0]).toBe(want);
  });

  it('레이스로 가면 특훈권이 만료된다는 창이 뜨면 취소하고 섬 특훈을 한다', async () => {
    const g = game([{}], { startTurn: 13, friendly: () => ({ friends: 0, extras: 2 }) });
    // 흉내: 레이스를 누르면 만료 창이 뜨고, 취소하면 메인으로 돌아간다
    g.recipes[0] = { ...g.recipes[0]!, useTicket: true, tap: LIST_BACK };
    g.island.ticket = () => true;
    const taps: Point[] = [];
    const { tap } = g.device;
    g.device.tap = async (p) => {
      taps.push(p);
      await tap(p);
    };
    // 흉내 게임에는 섬 특훈 화면이 없어, 고르면 화면이 그대로라 멈춘다
    const r = await play(g, { maxRuns: 1 });
    expect(r.kind).toBe('stopped');
    const at = taps.findIndex((p) => same(p, LIST_BACK));
    expect(taps.slice(at, at + 3)).toEqual([LIST_BACK, TRAINING, ISLAND]);
    expect(g.done).toEqual([]);
  });

  it('나갈 레이스가 없고 실패율이 높으면 돌아가서 외출한다', async () => {
    const g = game([{}], { startTurn: 13, fail: 30, friendly: () => ({ friends: 0, extras: 2 }) });
    g.recipes[0] = { ...g.recipes[0]!, noRace: true, tap: LIST_BACK };
    const r = await play(g, { maxRuns: 1 });
    expect(r.kind).toBe('limit');
    expect(new Set(g.done.slice(0, 11))).toEqual(new Set(['외출']));
  });

  it('데뷔전에는 적성 표시와 상관없이 나간다', async () => {
    const g = game([{}], { startTurn: 12 });
    g.recipes[0] = { ...g.recipes[0]!, raceList: true };
    g.raceFits = () => false;
    await play(g, { maxRuns: 1 });
    expect(g.done[0]).toBe('출전');
  });

  it('데뷔전 뒤에는 섬 특훈을 우정 3명부터 쓴다', async () => {
    for (const n of [2, 3] as const) {
      const g = game([{}], { startTurn: 13 });
      g.island.friends = () => n;
      const taps: Point[] = [];
      const { tap } = g.device;
      g.device.tap = async (p) => {
        taps.push(p);
        await tap(p);
      };
      await play(g, { maxRuns: 1 });
      expect(taps.some((p) => same(p, ISLAND))).toBe(n === 3);
    }
  });

  it.each([
    ['2명 이상이면 섬 특훈을 고른다', [2], true],
    ['1명이면 고르지 않는다', [1], false],
    ['한 장만 2명으로 보이면 고르지 않는다', [2, 1], false],
  ] as const)('우정 %s', async (_, reads, used) => {
    const g = game([{}]);
    const taps: Point[] = [];
    const { tap } = g.device;
    let n = 0;
    g.island.friends = () => reads[n++ % reads.length]!;
    g.device.tap = async (p) => {
      taps.push(p);
      await tap(p);
    };
    // 흉내 게임에는 섬 특훈 화면이 없어, 고르면 화면이 그대로라 멈춘다
    const r = await play(g, { maxRuns: 1 });
    expect(taps.some((p) => same(p, ISLAND))).toBe(used);
    expect(r.kind).toBe(used ? 'stopped' : 'limit');
  });

  it.each([
    ['80 이상이 3명 미만이면 쓴다', 1, true, 0, true],
    ['80 이상이 3명이면 우정 인원을 본다', 1, true, 3, false],
    ['특훈권이 없으면 훈련한다', 1, false, 0, false],
    ['데뷔전 뒤에는 쓰지 않는다', 13, true, 0, false],
  ] as const)('섬 특훈권: 우정도 %s', async (_, startTurn, ticket, bonded, used) => {
    const g = game([{}], { startTurn });
    g.island.ticket = () => ticket;
    const { read } = g.reader;
    g.reader.read = async (px) => {
      const s = await read(px);
      if (s.kind !== 'menu' || !bonded) return s;
      const partners = (s.partners ?? []).map((p, i) =>
        s.selected < bonded && !i ? { ...p, bond: 85, band: 'orange' as const } : p,
      );
      return { ...s, partners };
    };
    const taps: Point[] = [];
    const { tap } = g.device;
    g.device.tap = async (p) => {
      taps.push(p);
      await tap(p);
    };
    const r = await play(g, { maxRuns: 1 });
    expect(taps.some((p) => same(p, ISLAND))).toBe(used);
    expect(r.kind).toBe(used ? 'stopped' : 'limit');
    // 우정도를 세려고 다섯 훈련을 모두 본 뒤에 고른다
    if (used) expect(afterCheck(taps).findIndex((p) => same(p, ISLAND))).toBe(5);
  });

  it.each([
    ['정했으면 결정을 누른다', 2, [0.9, 0.9]],
    ['정하지 않았으면 훈련을 고른다', 0, [0.92, 0.92]],
  ] as const)('섬 특훈 화면: 쓰기로 %s', async (_, friends, want) => {
    const g = game([{}]);
    const taps: Point[] = [];
    const { tap } = g.device;
    const skip: Point = [0.92, 0.92];
    let open = friends === 0;
    g.island.friends = () => friends;
    g.recipes.unshift({ ...g.recipes[0]!, name: '섬 특훈', skip, matches: () => open });
    g.device.tap = async (p) => {
      taps.push(p);
      if (same(p, ISLAND)) open = true;
      else if (open) open = false;
      else await tap(p);
    };
    const r = await play(g, { maxRuns: 1 });
    const pressed = taps.filter((p) => same(p, skip) || same(p, [0.9, 0.9]));
    expect(pressed[0]).toEqual(want);
    // 결정해도 턴이 안 넘어가고 훈련 화면과 번갈아 나오면 멈춘다
    expect(r.kind).toBe(friends ? 'stopped' : 'limit');
    if (friends) expect(pressed).toHaveLength(6);
  });

  it('then이 있으면 이어서 누르고, 같은 화면이 되풀이되면 멈춘다', async () => {
    const g = game([{}], { startTurn: 12 });
    const taps: Point[] = [];
    const { tap } = g.device;
    const then: Point = [0.91, 0.91];
    g.recipes[0] = { ...g.recipes[0]!, then };
    // 첫 탭으로 메인에 돌아가지만 턴은 그대로다
    g.device.tap = async (p) => {
      taps.push(p);
      if (same(p, [0.9, 0.9])) g.show('main');
      else await tap(p);
    };
    const r = await play(g);
    expect(r.kind).toBe('stopped');
    expect(afterCheck(taps).slice(0, 3)).toEqual([RACE, [0.9, 0.9], then]);
    expect(taps.filter((p) => same(p, then))).toHaveLength(6);
  });

  it('다시 켠 뒤 메인을 보기 전에 멈춰도 하던 회차를 잃지 않는다', async () => {
    const g = game([{ event: 20, got: true }]);
    const race = g.recipes.shift()!;
    const first = await play(g);
    // 여전히 모르는 화면(레이스)이라 메인을 못 보고 또 멈춘다
    const second = await play(g, {}, first.dir);
    expect(second.kind).toBe('stopped');
    g.recipes.unshift(race);
    const third = await play(g, {}, first.dir);
    expect(third.kind).toBe('got');
    expect(third.rows).toHaveLength(1);
    expect(third.rows[0]!.note).not.toContain('다른 육성');
    expect(fs.existsSync(path.join(first.dir, '진행중.json'))).toBe(false);
  });

  it('데뷔전까지는 실패율이 높으면 쉰다', async () => {
    const g = game([{}], { fail: 30 });
    await play(g, { maxRuns: 1 });
    // 1~11턴. 데뷔전 뒤에는 레이스를 찾는다
    expect(g.done.slice(0, 11)).toEqual(Array(11).fill('휴식'));
  });

  it('데뷔전까지는 체력이 낮으면 훈련을 보지 않고 쉰다', async () => {
    const g = game([{}], { energy: () => 40 });
    await play(g, { maxRuns: 1 });
    // 1~11턴. 데뷔전 뒤에는 우정 트레이닝을 먼저 본다
    expect(g.done.slice(0, 11)).toEqual(Array(11).fill('휴식'));
  });

  it('연습에서는 한 번도 누르지 않고 기록하지 않는다', async () => {
    const g = game([{}]);
    const abort = new AbortController();
    let taps = 0;
    let looks = 0;
    const dir = tmp();
    await runLoop(
      {
        ...g,
        device: { ...g.device, tap: async () => void taps++ },
        reader: {
          ...g.reader,
          read: async (px) => {
            if (++looks > 50) abort.abort();
            return g.reader.read(px);
          },
        },
        config: { ...CONFIG, practice: true },
        deck: DECK,
        deckSeen: null,
        cards: cards(),
        load: () => ({ table: TABLE, data: DATA }),
        learn: () => undefined,
        confirm: async () => null,
        runLog: fileRunLog(dir),
        log: () => undefined,
      },
      abort.signal,
    );
    expect(taps).toBe(0);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});
