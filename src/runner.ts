/** 한 바퀴: 육성(train) → 못 얻었으면 포기(quit) → 다시 시작(start). 모르는 화면에서는 누르지 않고 멈춘다 */
import type { Config } from './config.ts';
import { chooseEvent, chooseTraining, saysShrewd, shrewdEvent, STATS, toBond, type MenuRead } from './decide.ts';
import type { Device, Pixels, Point } from './device.ts';
import type { EventTable, TableRow } from './event-table.ts';
import type { EventScreen, MainScreen, MenuScreen, Reader } from './reader.ts';
import type { Phase, Recipe } from './recipes.ts';
import { RESULTS, type CurrentRun, type Result, type RunLog } from './run-log.ts';
import type { UmaData } from './uma-data.ts';

export interface RunnerDeps {
  config: Config;
  device: Device;
  reader: Reader;
  recipes: readonly Recipe[];
  table: EventTable;
  data: UmaData;
  /** 표에 없던 이벤트를 표에 더한다 */
  learn(row: TableRow): void;
  /** 사람에게 예/아니요를 묻는다. 물을 수 없으면 null */
  confirm(question: string): Promise<boolean | null>;
  runLog: RunLog;
  log(line: string): void;
  sleep(ms: number): Promise<void>;
  now(): number;
}
/** 멈춘 까닭 */
export interface Outcome {
  kind: 'got' | 'check' | 'limit' | 'stopped';
  message: string;
}

/** 누른 뒤 화면이 바뀌기를 기다리는 시간 */
const AFTER_TAP = 700;
/** 훈련·휴식처럼 연출이 이어지는 것 */
const AFTER_TURN = 2_000;
const LOOK_AGAIN = 500;
/** 모르는 화면이 이만큼 이어지면 멈춘다. 레이스와 훈련 연출은 이보다 짧다 */
const UNKNOWN_MS = 45_000;
/** 같은 자리를 이만큼 이어서 눌러도 그대로면 멈춘다. 대화는 여러 번 누를 수 있다 */
const SAME_TAP = 6;
const SAME_NEXT = 40;
/** 상세 화면의 컨디션 목록에서 '수완가'를 이만큼 이어서 못 봐야 없는 것으로 본다. 크기를 바꿔 가며 읽는다 */
const ABSENT = 3;
const SCALES = [1, 1.6];
/** 상세 화면에서 이만큼 읽어도 컨디션 목록을 못 찾으면 멈춘다 */
const DETAIL_LOOKS = 10;
/** 턴이나 체력을 이만큼 이어서 못 읽으면 멈춘다 */
const UNREAD = 6;

export async function runLoop(d: RunnerDeps, signal?: AbortSignal): Promise<Outcome> {
  const { config: c } = d;
  let phase = 'train' as Phase;
  let started = 0;
  let run = null as CurrentRun | null;
  /** 앞에서 멈춘 회차. 첫 메인 화면을 봐야 이어지는지 안다 */
  let saved = d.runLog.load();
  let menus = new Map<number, MenuRead>();
  let rest = false;
  /** 수완가 이벤트를 봤고 결과를 아직 확인하지 않음 */
  let waiting = false;
  /** 이벤트의 대화창에서 '수완가'를 읽음 */
  let heard = false;
  /** 능력 상세에서 확인하는 중. tab = 컨디션을 눌렀음 */
  let detail: { looks: number; absent: number; tab: boolean } | null = null;
  /** 확인이 끝나 상세 화면을 닫는 중 */
  let closing: 'notShown' | 'missed' | null = null;
  let unknownSince: number | null = null;
  let unread = 0;
  let last = { key: '', times: 0 };
  let seen = '';
  let clock = d.now();

  const tap = async (at: Point, key: string, what: string, wait = AFTER_TAP, limit = SAME_TAP) => {
    last = { key, times: last.key === key ? last.times + 1 : 1 };
    if (c.practice) {
      if (last.times === 1) d.log(`[연습] ${what}`);
      await d.sleep(LOOK_AGAIN);
      return null;
    }
    if (last.times > limit) return stop(`눌러도 화면이 그대로예요: ${what}`);
    if (last.times === 1) d.log(what);
    await d.device.tap(at);
    await d.sleep(wait);
    return null;
  };
  const stop = (message: string): Outcome => ({ kind: 'stopped', message });
  const finish = (result: Result, note?: string) => {
    if (c.practice) return `[연습] ${RESULTS[result]}`;
    // 이벤트 중에 켜서 메인을 아직 못 봤을 수 있다
    const { line, total } = d.runLog.finish(run ?? saved ?? begin(0), result, note);
    saved = null;
    run = null;
    d.log(line);
    d.log(`누적: ${total}`);
    return `${line}\n${total}`;
  };
  const begin = (turn: number): CurrentRun => ({
    startedAt: new Date(d.now()).toISOString(),
    ms: 0,
    turn,
    shown: false,
    // 중간부터 시작했으면 앞에서 이벤트가 지나갔을 수 있다
    unsure: turn > 1,
  });

  /** 이 회차를 끝내고 다시 육성한다 */
  const retry = (result: 'notShown' | 'missed'): Outcome | null => {
    const text = finish(result);
    waiting = false;
    heard = false;
    if (c.practice) return { kind: 'check', message: `다시 육성할 때예요\n${text}` };
    if (started >= c.maxRuns)
      return { kind: 'limit', message: `정한 ${c.maxRuns}회를 다 돌렸어요\n${text}` };
    if (!d.recipes.some((r) => r.when === 'quit'))
      return stop(`육성 포기 화면이 등록되지 않아 멈췄어요\n${text}`);
    phase = 'quit';
    return null;
  };

  const onMain = async (s: MainScreen): Promise<Outcome | null> => {
    if (phase === 'quit') return tap(s.buttons.menu, 'menu', '메뉴 열기(육성 포기)');
    if (s.turn === null) {
      if (++unread >= UNREAD) return stop('몇 월인지 읽지 못했어요');
      await d.sleep(LOOK_AGAIN);
      return null;
    }
    if (phase === 'start') phase = 'train';
    if (!run) {
      const resumed = saved && s.turn >= saved.turn;
      if (!resumed && s.turn > c.lastTurn)
        return stop('기한이 지난 육성이에요. 새로 시작한 육성에서 켜 주세요');
      if (saved && !resumed) {
        run = saved;
        finish('check', '끝나기 전에 다른 육성을 시작함');
      }
      run = resumed ? saved! : begin(s.turn);
      saved = null;
      started++;
      run.shown ||= waiting;
      waiting = run.shown;
      d.log(resumed ? '하던 회차를 이어서 해요' : `육성 시작(이번 실행 ${started}번째)`);
    }
    if (run.turn !== s.turn) {
      menus = new Map();
      rest = false;
      run.turn = s.turn;
    }
    if (closing) {
      const result = closing;
      closing = null;
      return retry(result);
    }
    const over = s.turn > c.lastTurn;
    if (over && !waiting && !run.unsure) return retry('notShown');
    // 이벤트가 지나갔거나, 놓쳤을 수 있는데 기한이 끝났다: 능력 상세에서 확인한다
    if (waiting || over) {
      detail ??= { looks: 0, absent: 0, tab: false };
      return tap(s.buttons.detail, 'detail', '능력 상세에서 수완가 확인');
    }
    d.runLog.save(c.practice ? null : run);
    const key = `${run.startedAt}:${s.turn}`;
    if (s.raceDay) return tap(s.buttons.race, `race:${key}`, `${s.turn}턴: 레이스`);
    if (s.energy === null) {
      if (++unread >= UNREAD) return stop('체력을 읽지 못했어요');
      await d.sleep(LOOK_AGAIN);
      return null;
    }
    unread = 0;
    const tired = s.energy <= c.restBelow;
    return tired || rest
      ? tap(
          s.buttons.rest!,
          `rest:${key}`,
          `${s.turn}턴: 휴식(${tired ? `체력 ${s.energy}` : '실패율이 높음'})`,
          AFTER_TURN,
        )
      : tap(s.buttons.training!, `training:${key}`, `${s.turn}턴: 트레이닝`);
  };

  const onMenu = async (s: MenuScreen): Promise<Outcome | null> => {
    if (phase !== 'train' || !run || rest) return tap(s.back, 'back', '돌아가기');
    menus.set(s.selected, s);
    const key = `${run.startedAt}:${run.turn}`;
    const next = STATS.findIndex((_, i) => !menus.has(i));
    // 고른 훈련을 다시 누르면 훈련해 버린다: 아직 안 본 것은 고른 것이 아니다
    if (next >= 0) return tap(s.buttons[next]!, `look:${key}:${next}`, `${STATS[next]} 살펴보기`);
    const best = chooseTraining(menus, c.maxFailRate);
    if (best === null) {
      rest = true;
      return tap(s.back, 'back', '할 만한 훈련이 없어 돌아가기');
    }
    if (best !== s.selected)
      return tap(s.buttons[best]!, `pick:${key}:${best}`, `${STATS[best]} 고르기`);
    const m = menus.get(best)!;
    return tap(
      s.buttons[best]!,
      `train:${key}`,
      `${run.turn}턴: ${STATS[best]} 훈련(우정도 80 미만 ${toBond(m)}명, 실패율 ${m.failRate}%)`,
      AFTER_TURN,
    );
  };

  const onEvent = async (s: EventScreen): Promise<Outcome | null> => {
    if (phase === 'quit') return null;
    if (phase === 'start') phase = 'train';
    if (waiting && saysShrewd(s.dialog)) heard = true;
    // 바뀌는 중인 화면을 누르지 않게 두 번 같아야 누른다
    const look = `${s.title}:${s.choices.length}`;
    const settled = seen === look;
    seen = look;
    if (!settled) {
      await d.sleep(LOOK_AGAIN);
      return null;
    }
    if (!s.choices.length) return tap(s.next, `next:${s.title}`, '대화 넘기기', AFTER_TAP, SAME_NEXT);
    const kind = shrewdEvent(s, d.table);
    if (kind === 'yes' && !waiting) {
      d.log(`수완가 이벤트가 떴어요: ${s.title}`);
      waiting = true;
    }
    if (run) {
      run.shown ||= kind === 'yes';
      run.unsure ||= kind === 'near';
      d.runLog.save(c.practice ? null : run);
    }
    const { index, why, learn } = await chooseEvent(s, d.table, d.data);
    if (learn && !c.practice) {
      d.learn(learn);
      d.log(`이벤트 표에 더했어요: ${learn.title}`);
    }
    return tap(
      s.choices[index]!,
      `event:${run?.turn}:${look}`,
      `이벤트 "${s.title}": ${index + 1}번(${why})`,
    );
  };

  /** 능력 상세 창(으로 보이는 화면). 컨디션 목록에 수완가가 있는지 본다 */
  const onDetail = async (px: Pixels): Promise<Outcome | null> => {
    const look = detail!;
    const lines = await d.reader.text(px, SCALES[look.looks++ % SCALES.length]);
    if (lines.some((l) => saysShrewd(l.text))) {
      const text = finish('got', '능력 상세에서 확인');
      return { kind: 'got', message: `수완가를 얻었어요!\n${text}` };
    }
    const list = lines.find((l) => /컨디션/.test(l.text.replace(/\s/g, '')));
    if (list && !look.tab) {
      // 탭일 수 있다: 한 번 눌러 목록을 연다. 제목이면 눌러도 그대로다
      look.tab = true;
      return tap(list.at, 'condition', '컨디션 열기');
    }
    look.absent = list ? look.absent + 1 : 0;
    if (look.absent >= ABSENT) return absent();
    if (look.looks < DETAIL_LOOKS) {
      await d.sleep(LOOK_AGAIN);
      return null;
    }
    const text = finish('check', '능력 상세에서 컨디션을 못 찾음');
    return { kind: 'check', message: `수완가가 있는지 직접 확인해 주세요\n${text}` };
  };

  /** 상세 화면에 수완가가 없다. 처음 한 번은 사람에게 확인받고, 그 뒤로는 스스로 다시 육성한다 */
  const absent = async (): Promise<Outcome | null> => {
    detail = null;
    if (heard) {
      const text = finish('check', "이벤트에서는 '수완가'를 읽었는데 상세에는 없음");
      return { kind: 'check', message: `수완가가 있는지 직접 확인해 주세요\n${text}` };
    }
    if (!c.practice && !d.runLog.trusted()) {
      const none = await d.confirm(
        '능력 상세에서 수완가를 못 찾았어요. 화면에 수완가가 정말 없나요?',
      );
      clock = d.now();
      if (none === null) {
        const text = finish('check', '상세 화면을 처음 읽어 확인이 필요함');
        return { kind: 'check', message: `수완가가 있는지 직접 확인해 주세요\n${text}` };
      }
      if (!none) {
        const text = finish('got', '사람이 확인함');
        return { kind: 'got', message: `수완가를 얻었어요!\n${text}` };
      }
      d.runLog.trust();
    }
    const result = run?.shown || waiting ? 'missed' : 'notShown';
    if (c.practice) return retry(result);
    closing = result;
    return null;
  };

  while (!signal?.aborted) {
    const t = d.now();
    // 컴퓨터가 잠들었던 시간은 세지 않는다
    if (run) run.ms += Math.min(60_000, t - clock);
    clock = t;
    const px = await d.device.capture();
    const recipe = detail ? undefined : d.recipes.find((r) => r.when === phase && r.matches(px));
    if (recipe) {
      unknownSince = null;
      const o = await tap(recipe.tap, `screen:${recipe.name}`, recipe.name);
      if (o) return o;
      continue;
    }
    const s = await d.reader.read(px, { dialog: waiting && !detail });
    if (s.kind !== 'unknown') unknownSince = null;
    if (s.kind !== 'event') seen = '';
    let out: Outcome | null = null;
    if (s.kind === 'main') out = await onMain(s);
    else if (s.kind === 'menu') out = await onMenu(s);
    else if (s.kind === 'event') out = await onEvent(s);
    else if (s.kind === 'start') {
      if (run) return stop('육성하던 중에 시작 화면이 나왔어요');
      phase = 'start';
      if (saved && !c.practice) finish('check', '끝나기 전에 다른 육성을 시작함');
      out = await tap(s.start, 'start', '육성 시작', AFTER_TURN);
    } else if (detail) out = await onDetail(px);
    else if (closing) {
      last = { key: 'back', times: last.key === 'back' ? last.times + 1 : 1 };
      if (last.times > SAME_TAP) out = stop('능력 상세 창을 닫지 못했어요');
      else {
        await d.device.back();
        await d.sleep(AFTER_TAP);
      }
    } else {
      // 포기한 뒤의 첫 화면이면 다시 시작하는 쪽으로 넘어간다
      if (phase === 'quit' && d.recipes.some((r) => r.when === 'start' && r.matches(px)))
        phase = 'start';
      unknownSince ??= d.now();
      if (!c.practice && d.now() - unknownSince >= UNKNOWN_MS) {
        d.runLog.save(run);
        return stop('모르는 화면이에요. 화면을 등록하거나 직접 넘긴 뒤 다시 켜 주세요');
      }
      await d.sleep(LOOK_AGAIN);
    }
    if (out) {
      if (run && !c.practice) d.runLog.save(run);
      return out;
    }
  }
  if (run && !c.practice) d.runLog.save(run);
  return stop('멈췄어요');
}
