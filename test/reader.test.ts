/** 인자 공방의 실기기 캡처(태블릿, 접은 폴드, 펼친 폴드)로 읽기와 고르기를 함께 본다 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { bestChoice, givesShrewd } from '../src/choices.ts';
import { chooseEvent, chooseTraining, saysShrewd, shrewdEvent, toBond } from '../src/decide.ts';
import { resolveDeck, whoIs } from '../src/deck.ts';
import { decode } from '../src/device.ts';
import { addRow, lookup, parseTable, writeTable } from '../src/event-table.ts';
import { createReader, type EventScreen, type MenuScreen } from '../src/reader.ts';
import { loadRecipes } from '../src/recipes.ts';
import { formatLog, parseLog, summary } from '../src/run-log.ts';
import { cards, loadUmaData, supports, UMA } from '../src/uma-data.ts';

const file = (f: string) => path.join(UMA, `fixtures/capture/${f}.jpg`);
const px = (f: string) => decode(fs.readFileSync(file(f)));
const reader = createReader();
afterAll(() => reader.dispose());
const read = async (f: string, dialog = false) => reader.read(await px(f), { dialog });
const tablet = (f: string) => `tablet/tablet_${f}`;

describe('화면', () => {
  it.each([
    [tablet('hud_left10'), 2, 77, false],
    [tablet('hud_left04'), 21, 100, false],
    [tablet('hud_race'), 12, 91, true],
    [tablet('main143_raceday'), 12, 40, true],
    ['fold/fold_training_21', 1, 100, false],
    ['fold/unfold_training_16', 4, 65, false],
  ] as const)('육성 메인 %s', async (f, turn, energy, raceDay) => {
    const s = await read(f);
    expect(s).toMatchObject({ kind: 'main', turn, raceDay });
    expect(Math.abs((s.kind === 'main' ? s.energy! : -99) - energy)).toBeLessThanOrEqual(3);
  });

  it('시기 띠의 테두리가 줄로 남는 배경에서도 턴을 읽는다', async () => {
    const shot = fs.readFileSync(path.join(import.meta.dirname, 'fixtures/시기테두리.png'));
    expect(await reader.read(await decode(shot))).toMatchObject({ kind: 'main', turn: 5, energy: 35 });
  });

  it('훈련 다섯을 읽고 우정도 80 미만이 많은 것을 고른다', async () => {
    const menus = new Map<number, MenuScreen>();
    for (const n of ['speed', 'stamina', 'power', 'guts', 'wit']) {
      const s = await read(tablet(`train_a_${n}`));
      if (s.kind === 'menu') menus.set(s.selected, s);
    }
    expect([...menus.keys()]).toEqual([0, 1, 2, 3, 4]);
    const best = chooseTraining(menus, 10)!;
    const most = Math.max(...[...menus.values()].map(toBond));
    expect(toBond(menus.get(best)!)).toBe(most);
  });

  it('단추 안의 그림이 띠를 갈라도 선택지로 읽는다', async () => {
    const shot = fs.readFileSync(path.join(import.meta.dirname, 'fixtures/선택지그림.png'));
    const s = (await reader.read(await decode(shot))) as EventScreen;
    expect(s).toMatchObject({ kind: 'event', band: 'scenario' });
    expect(s.choices.map(([, y]) => Math.round(y * 100))).toEqual([56, 65]);
  });

  it('이벤트의 종류와 선택지 자리', async () => {
    expect(await read(tablet('event_support_sr'))).toMatchObject({
      band: 'support',
      title: '프린세스, 도주!',
    });
    const sr = (await read(tablet('event_support_sr'))) as EventScreen;
    expect(await sr.readLabels()).toEqual(['다음은 술래 교대!', '핸디캡을 좀 주는 게 어때?']);
    const chara = (await read(tablet('event152_choice'))) as EventScreen;
    expect([chara.band, chara.choices.length]).toEqual(['chara', 2]);
    const fold = (await read('fold/fold_training_30')) as EventScreen;
    expect([fold.band, fold.choices.length]).toEqual(['chara', 2]);
    // 결과 줄과 대화창을 선택지로 보지 않는다
    for (const f of [tablet('event_scenario'), tablet('event_hint_hanshin'), 'fold/fold_training_16'])
      expect(((await read(f)) as EventScreen).choices, f).toEqual([]);
    expect(((await read(tablet('event_scenario'), true)) as EventScreen).dialog).toContain('참가했다');
  });

  it('모르는 화면은 모른다고 한다', async () => {
    for (const f of [tablet('learn143_confirm'), 'fold/fold_training_28', 'fold/unfold_training_06'])
      expect((await read(f)).kind, f).toBe('unknown');
    expect((await read(tablet('start'))).kind).toBe('start');
  });
});

describe('이벤트', () => {
  const data = loadUmaData('110901', supports().map((s) => s.id));
  const table = parseTable(writeTable(data.events, '라인 크라프트', null));

  it('편성 밖 서포트와 모르는 이벤트는 고른 것을 표에 더하고, 다음에는 표에서 고른다', async () => {
    const own = loadUmaData('110901', ['10015']);
    let md = writeTable(own.events, '', null);
    const s = (await read(tablet('event_support_sr'))) as EventScreen;
    const first = await chooseEvent(s, parseTable(md), own);
    expect(first).toMatchObject({ why: '편성 밖 서포트, 우정도', learn: { title: '프린세스, 도주!' } });
    md = addRow(md, first.learn!);
    const blind = { ...s, readLabels: () => Promise.reject(new Error('다시 읽지 않아야 한다')) };
    expect(await chooseEvent(blind, parseTable(md), own)).toEqual({ index: first.index, why: '표' });

    const fold = (await read('fold/fold_training_30')) as EventScreen;
    const other = await chooseEvent(fold, parseTable(md), own);
    expect(other.learn).toMatchObject({ title: '외계인, 알고 싶어?', kind: '자동 추가' });
    expect(other.learn!.labels).toContain('수습하는 편이 좋겠어');
    md = addRow(md, other.learn!);
    // 다시 만들어도 더한 줄은 남는다
    const again = parseTable(writeTable(own.events, '', parseTable(md)));
    expect(lookup(again, fold.title)?.title).toBe('외계인, 알고 싶어?');
    expect(lookup(again, s.title, true)?.title).toBe('프린세스, 도주!');
  });

  it('수완가 이벤트일 수 있는 제목은 표에 더하지 않는다', async () => {
    const near = {
      band: 'chara',
      title: '포기할 수 업는 간!!',
      choices: [[0, 0], [0, 0]],
      readLabels: async () => ['가', '나'],
    } as unknown as EventScreen;
    const t = { ...table, rows: table.rows.map((r) => (r.shrewd ? { ...r, title: '포기할 만한 이유' } : r)) };
    expect(shrewdEvent(near, t)).toBe('near');
    expect((await chooseEvent(near, t, data)).learn).toBeUndefined();
  });

  it('서포트 이벤트는 화면에서, 나머지는 표에서 고른다', async () => {
    const support = (await read(tablet('event_support_sr'))) as EventScreen;
    expect((await chooseEvent(support, table, data)).why).toBe('우정도');
    const chara = (await read(tablet('event152_choice'))) as EventScreen;
    const row = lookup(table, chara.title)!;
    expect(row.title).toBe('추가 자율 트레이닝');
    expect(await chooseEvent(chara, table, data)).toEqual({ index: row.pick - 1, why: '표' });
  });

  it('표를 다시 만들어도 고친 번호가 남는다', () => {
    const edited = parseTable(
      writeTable(data.events, '', {
        fallback: 2,
        rows: [{ title: '댄스 레슨', pick: 2, shrewd: false, kind: '육성마', labels: '' }],
      }),
    );
    expect(edited.fallback).toBe(2);
    expect(lookup(edited, '댄스 레슨')?.pick).toBe(2);
    expect(edited.rows.filter((r) => r.shrewd)).toHaveLength(1);
  });

  it('수완가 이벤트', () => {
    const at = (title: string, band: EventScreen['band'] = 'chara') =>
      shrewdEvent({ title, band } as EventScreen, table);
    expect(at('포기할 수 없는 건!')).toBe('yes');
    expect(at('포기할 수 없는 건!', 'support')).toBe('no');
    expect(at('댄스 레슨')).toBe('no');
    expect(saysShrewd('컨디션이 「수완가」가 되었다')).toBe(true);
    expect(saysShrewd('의욕이 올랐다. 스피드가 10 올랐다')).toBe(false);
  });

  it('수완가를 확실히 주는 선택지가 있으면 그것을 고른다', () => {
    const pick = (id: string) =>
      bestChoice(
        loadUmaData(id, []).events.all.find((e) => e.owner.kind === 'chara' && givesShrewd(e.event))!
          .event,
      );
    expect([pick('104701'), pick('102002')]).toEqual([1, 0]);
  });
});

it('화면 등록표는 같은 화면만 알아본다', async () => {
  const dir = path.join(UMA, 'fixtures/capture/tablet');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shrewd-recipes-'));
  fs.copyFileSync(path.join(dir, 'tablet_learn143_confirm.jpg'), path.join(tmp, 'a.jpg'));
  fs.writeFileSync(
    path.join(tmp, 'screens.json'),
    JSON.stringify([
      { name: '확인', when: 'quit', image: 'a.jpg', look: [0.06, 0.02, 0.88, 0.06], tap: [0.7, 0.92] },
    ]),
  );
  const [r] = await loadRecipes(tmp);
  expect(r!.matches(await px(tablet('learn143_confirm')))).toBe(true);
  for (const f of ['start', 'learn143_done', 'hud_left10', 'skill_top'])
    expect(r!.matches(await px(tablet(f))), f).toBe(false);
});

it('사람이 기록을 고치면 누적도 따라간다', () => {
  const rows = parseLog(
    formatLog([
      { startedAt: '2026-12-30 10:00', time: '0:12:30', result: '확인 필요', turn: '20', note: '' },
      { startedAt: '2026-12-30 10:15', time: '1:00:30', result: '이벤트 미등장', turn: '25', note: '' },
    ]).replace('| 확인 필요 | 20', '| 이벤트 등장, 획득 | 20'),
  );
  expect(summary(rows)).toBe(
    '총 2회 · 총 시간 1:13:00 · 평균 0:36:30 · 이벤트 미등장 1회 · 이벤트 등장, 획득 실패 0회 · 이벤트 등장, 획득 1회 · 확인 필요 0회',
  );
});

describe('편성', () => {
  const quiet = { cards: cards(), supports: supports(), log: () => undefined };
  const answers = (...list: string[]) => async () => list.shift() ?? '';

  it('최종 확인 화면에서 읽고, 확실하지 않은 칸을 알린다', async () => {
    const got = (await reader.deck(await px(tablet('start'))))!;
    const trainee = cards().find((c) => c.id === got.trainee?.id)!;
    expect(`${trainee.title}${trainee.name}`).toContain('나리타 탑 로드');
    expect(got.supports.map((s) => s?.id)).toEqual(['30179', '20037', '20089', '30032', '30215', '30257']);
    expect(got.supports.map((s) => s?.sure)).toEqual([true, true, true, false, true, true]);
    const lines: string[] = [];
    await resolveDeck({ ...quiet, log: (l) => lines.push(l), ask: answers('') }, got, null);
    expect(lines.filter((l) => l.includes('확실하지 않음'))).toHaveLength(1);
    expect(await reader.deck(await px(tablet('hud_left10')))).toBeNull();
  });

  it('다른 화면이면 이름을 묻는다', async () => {
    const ask = answers('라인 크라프트', '1', '티아라가 그리는', '', '', '', '', '', '');
    const deck = await resolveDeck({ ...quiet, ask }, null, null);
    expect(cards().find((c) => c.id === deck.trainee)!.name).toBe('라인 크라프트');
    expect(deck.supports).toEqual(['30194', '', '', '', '', '']);
  });

  it('지난번 편성을 쓰고, 물을 수 없는데 모르면 멈춘다', async () => {
    const saved = { trainee: '110901', supports: ['30194', '', '', '', '', ''] };
    expect(await resolveDeck({ ...quiet, ask: null }, null, saved)).toEqual(saved);
    await expect(resolveDeck({ ...quiet, ask: null }, null, null)).rejects.toThrow('육성마');
  });
});

it('창의 글자를 자리와 함께 읽는다', async () => {
  const shot = await px(tablet('learn143_confirm'));
  const lines = await reader.text(shot);
  const hit = lines.find((l) => l.text.includes('투쟁심'))!;
  expect(hit.at[1]).toBeGreaterThan(0.2);
  expect(hit.at[1]).toBeLessThan(0.4);
});

const shotOf = async (f: string) => decode(fs.readFileSync(path.join(import.meta.dirname, f)));

it('능력 상세의 이름으로 육성마를 가른다', async () => {
  const [steel, rouge, summer] = ['109701', '100401', '100402'];
  for (const [f, id] of [['../screens/상세_수완가있음.png', steel], ['fixtures/상세없음.png', rouge]] as const) {
    const lines = await reader.text(await shotOf(f), 1, [0, 0.3]);
    expect(whoIs(lines, cards(), id!)).toBe('same');
    // 같은 우마무스메의 다른 의상도 다른 육성마다
    for (const other of [steel, rouge, summer]) if (other !== id) expect(whoIs(lines, cards(), other!)).toBe(id);
  }
  expect(whoIs([], cards(), steel!)).toBeNull();
});

it('시작 화면은 육성마와 덱 번호가 달라도 알아보고, 서로 섞이지 않는다', async () => {
  const start = (await loadRecipes(path.join(import.meta.dirname, '../screens'))).filter((r) => r.when === 'start');
  const seen = async (f: string) => {
    const shot = await shotOf(f);
    return start.filter((r) => r.matches(shot)).map((r) => r.name);
  };
  expect(await seen('../screens/육성마선택.png')).toEqual(['육성마 선택: 다음']);
  expect(await seen('fixtures/육성마선택_스틸인러브.png')).toEqual(['육성마 선택: 다음']);
  expect(await seen('../screens/계승선택.png')).toEqual(['계승 선택: 다음']);
  expect(await seen('fixtures/계승선택_스틸인러브.png')).toEqual(['계승 선택: 다음']);
  expect(await seen('../screens/서포트편성.png')).toEqual(['서포트 편성: 육성 시작!']);
  // 덱 이름이 달라도 된다: 덱 이름 줄을 지운다
  const deck = await shotOf('../screens/서포트편성.png');
  deck.data.fill(200, Math.round(deck.height * 0.16) * deck.width * 4, Math.round(deck.height * 0.2) * deck.width * 4);
  expect(start.filter((r) => r.matches(deck)).map((r) => r.name)).toEqual(['서포트 편성: 육성 시작!']);
});

it('자료의 문구가 게임과 달라도 제목이 확실하면 자료의 순서로 고른다', async () => {
  const data = loadUmaData('109701', ['30242']);
  const event = (title: string, labels: string[]): EventScreen => ({
    kind: 'event', band: 'support', title, dialog: '', next: [0, 0],
    choices: labels.map((_, i) => [0.5, 0.5 + i / 10] as const),
    readLabels: async () => labels,
  });
  const table = parseTable('기본 번호: 2');
  const pick = async (title: string, labels: string[]) => (await chooseEvent(event(title, labels), table, data)).index;
  const title = '아몬드 아이는 피하지 않아';
  expect(await pick(title, ['전혀 다른 문구예요', '이것도 다른 문구예요'])).toBe(0);
  // 수가 다르거나, 문구가 다른 자리에 있거나, 제목이 흐리면 기본 번호
  expect(await pick(title, ['전혀 다른 문구예요', '이것도 다른 문구예요', '셋째'])).toBe(1);
  expect(await pick(title, ['네 속도는 완벽해지려는 자세에서 온 걸까?', '전혀 다른 문구예요'])).toBe(1);
  expect(await pick('아몬드 아이는 하지', ['전혀 다른 문구예요', '이것도 다른 문구예요'])).toBe(1);
});

it('능력 상세의 컨디션 이름을 읽고, 목록이 아니면 없다고 하지 않는다', async () => {
  const tab = [0.287, 0.497] as const;
  const got = await shotOf('../screens/상세_수완가있음.png');
  for (const scale of [1.5, 2, 3]) expect(await reader.conditions(got, tab, scale)).toEqual(['행운 체질', '수완가']);
  expect(await reader.conditions(await shotOf('fixtures/상세없음.png'), tab)).toEqual([]);
  for (const f of ['fixtures/시기테두리.png', '../screens/육성메뉴.png'])
    expect(await reader.conditions(await shotOf(f), tab), f).toBeNull();
  // 목록이 아래로 더 이어지면 모른다: 칸 하나를 목록 끝에 옮겨 붙인다
  const row = got.width * 4;
  got.data.copyWithin(945 * row, 730 * row, 800 * row);
  expect(await reader.conditions(got, tab)).toBeNull();
});
