import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Config } from '../src/config.ts';
import type { Device, Point } from '../src/device.ts';
import { parseTable } from '../src/event-table.ts';
import type { EventScreen, MainScreen, MenuScreen, Reader, Screen } from '../src/reader.ts';
import type { Recipe } from '../src/recipes.ts';
import { fileRunLog, parseLog } from '../src/run-log.ts';
import { runLoop } from '../src/runner.ts';
import { loadUmaData } from '../src/uma-data.ts';

const TABLE = parseTable('기본 번호: 1\n| 2 | ★ | 포기할 수 없는 건! | 육성마 | |\n| 2 | | 댄스 레슨 | 육성마 | |');
const DATA = loadUmaData('110901', []);
const REST: Point = [0.1, 0.1];
const TRAINING: Point = [0.2, 0.1];
const RACE: Point = [0.3, 0.1];
const MENU: Point = [0.4, 0.1];
const DETAIL: Point = [0.7, 0.1];
const CONDITION: Point = [0.8, 0.2];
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
  /** 이벤트에서만 '수완가'가 보임 */
  onlyHeard?: boolean;
}

/** 게임 흉내: 턴이 흐르고, 누른 자리에 따라 화면이 바뀐다 */
function game(plans: Plan[], o: { fail?: number; energy?: () => number; startTurn?: number; blank?: boolean } = {}) {
  let no = 0;
  let turn = o.startTurn ?? 1;
  let screen: 'main' | 'menu' | 'choice' | 'result' | 'quit' | 'start' | 'race' | 'detail' = 'main';
  let selected = 0;
  let tab = false;
  let owned = false;
  let time = 0;
  const done: string[] = [];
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
    buttons: { rest: REST, training: TRAINING, race: RACE, menu: MENU, detail: DETAIL },
  });
  const menu = (): MenuScreen => ({
    kind: 'menu',
    selected,
    gains: [10, 0, 0, 0, 0],
    failRate: o.fail ?? 0,
    // 근성에 서포트가 가장 많다
    partners: Array.from({ length: selected === 3 ? 3 : 1 }, () => ({
      type: 'speed',
      bond: 20,
      band: 'blue',
      hint: false,
    })),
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
        if (same(p, REST)) endTurn();
        else if (same(p, TRAINING)) [screen, selected] = ['menu', 0];
        else if (same(p, RACE)) screen = 'race';
        else if (same(p, MENU)) screen = 'quit';
        else if (same(p, DETAIL)) [screen, tab] = ['detail', false];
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
      } else if (screen === 'result') screen = 'main';
      else if (screen === 'detail') tab ||= same(p, CONDITION);
      else if (screen === 'race') endTurn();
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
    text: async () =>
      o.blank
        ? []
        : [
            { text: '컨디션', at: CONDITION },
            ...(tab && owned ? [{ text: '수완가', at: [0.5, 0.5] as Point }] : []),
          ],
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
  lastTurn: 24,
  restBelow: 50,
  maxFailRate: 10,
  notifyUrl: null,
};
function play(g: ReturnType<typeof game>, over: Partial<Config> = {}, dir = tmp(), none: boolean | null = true) {
  const out = runLoop({
    ...g,
    config: { ...CONFIG, ...over },
    table: TABLE,
    data: DATA,
    learn: () => undefined,
    confirm: async () => {
      g.done.push('확인');
      return none;
    },
    runLog: fileRunLog(dir),
    log: () => undefined,
  });
  return out.then((o) => ({ ...o, rows: rows(dir), dir }));
}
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

  it('정한 횟수에서 멈추고 마지막 육성은 포기하지 않는다', async () => {
    const g = game([{}, {}, {}, {}]);
    const r = await play(g, { maxRuns: 2 });
    expect(r.kind).toBe('limit');
    expect(r.rows).toHaveLength(2);
    expect(g.done.filter((x) => x === '포기')).toHaveLength(1);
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

  it('시작 화면에서 켜면 육성을 시작한다', async () => {
    const g = game([{}, { event: 3, got: true }]);
    g.show('start');
    const r = await play(g);
    expect(r.kind).toBe('got');
    expect(g.done[0]).toBe('시작');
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

  it('실패율이 높으면 쉰다', async () => {
    const g = game([{}], { fail: 30 });
    await play(g, { maxRuns: 1 });
    expect(new Set(g.done)).toEqual(new Set(['휴식']));
  });

  it('체력이 낮으면 훈련을 보지 않고 쉰다', async () => {
    const g = game([{}], { energy: () => 40 });
    await play(g, { maxRuns: 1 });
    expect(new Set(g.done)).toEqual(new Set(['휴식']));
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
        table: TABLE,
        data: DATA,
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
