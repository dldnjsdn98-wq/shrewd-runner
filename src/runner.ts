/** 한 바퀴: 육성(train) → 못 얻었으면 포기(quit) → 다시 시작(start). 모르는 화면에서는 누르지 않고 멈춘다 */
import { DEBUT_TURN } from '@uma/domain/training';
import type { Config } from './config.ts';
import { bondedCount, chooseEvent, chooseFriendship, chooseTraining, friendships, maybeShrewd, saysShrewd, shrewdEvent, STATS, toBond, type MenuRead } from './decide.ts';
import { followDeck, label, whoIs, type Deck } from './deck.ts';
import type { Device, Pixels, Point } from './device.ts';
import { LEARNED, lookup, type EventTable, type TableRow } from './event-table.ts';
import { ISLAND, type IslandReader } from './island.ts';
import type { DeckRead, EventScreen, MainScreen, MenuScreen, Reader, TextLine } from './reader.ts';
import { LIST_BACK } from './race.ts';
import type { Phase, Recipe } from './recipes.ts';
import { RESULTS, type CurrentRun, type Result, type RunLog } from './run-log.ts';
import type { Named, UmaData } from './uma-data.ts';

export interface RunnerDeps {
  config: Config;
  device: Device;
  reader: Reader;
  recipes: readonly Recipe[];
  /** 무인도 시나리오의 섬 특훈 우정 인원과 건설 진척도 */
  island: IslandReader;
  /** 레이스 목록의 맨 위 레이스가 적성에 맞는지 */
  raceFits(px: Pixels): boolean;
  deck: Deck;
  /** 켤 때 최종 확인 화면에서 읽은 편성. 다른 화면에서 켰으면 null */
  deckSeen: DeckRead | null;
  /** 모든 육성마. 능력 상세의 이름을 견준다 */
  cards: readonly Named[];
  /** 편성에 맞는 이벤트 표와 자료. 화면의 편성이 다르면 다시 부른다. 수완가 이벤트가 없는 육성마면 null */
  load(deck: Deck): { table: EventTable; data: UmaData } | null;
  /** 표에 없던 이벤트를 표에 더한다 */
  learn(row: TableRow): void;
  /** 사람에게 y/n으로 묻는다. 물을 수 없으면 null */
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
/**
 * 훈련을 고른 뒤. 태블릿에서 0.3초면 다 바뀌고 0.15초면 아직 못 읽는다(2026-12 실측).
 * 고른 것이 아직 안 바뀐 화면이면 누르지 않고 SETTLE까지 다시 찍는다
 */
const AFTER_LOOK = 400;
const SETTLE = 1_500;
/** 모르는 화면이 이만큼 이어지면 멈춘다. 레이스와 훈련 연출은 이보다 짧다 */
const UNKNOWN_MS = 45_000;
/** 같은 자리를 이만큼 이어서 눌러도 그대로면 멈춘다. 대화는 여러 번 누를 수 있다 */
const SAME_TAP = 6;
const SAME_NEXT = 40;
/** 상세 화면의 컨디션 목록에서 '수완가'를 이만큼 이어서 못 봐야 없는 것으로 본다. 크기를 바꿔 가며 읽는다 */
const ABSENT = 3;
const SCALES = [1, 1.6];
const NAME_LINE_SCALES = [2, 1.5, 3];
/** 상세 화면에서 이만큼 읽어도 컨디션 목록을 못 찾으면 멈춘다 */
const DETAIL_LOOKS = 10;
/** 상세 화면의 육성마 이름은 탭의 이만큼 위까지에 있다. 못 알아보면 크기를 바꿔 읽는다 */
const NAME_ABOVE = 0.2;
const NAME_SCALES = [1, 1.6, 2];
/** 턴이나 체력을 이만큼 이어서 못 읽으면 멈춘다 */
const UNREAD = 6;
/** 섬 특훈권을 쓰는 우정 인원: 데뷔전까지 / 그 뒤 */
const TICKET = { early: 2, late: 3 };
/** 데뷔전까지: 우정도 80 이상인 서포트가 이보다 적으면 우정 인원과 상관없이 섬 특훈권을 쓴다 */
const BONDED = 3;
/** 데뷔전 뒤에 우정 트레이닝 1명으로 훈련하려면 함께 있어야 하는 다른 사람 수. behind = 섬 포인트가 위험할 때 */
const OTHERS = { normal: 3, behind: 1 };
/** 마지막 이만큼의 턴에 건설 진척도가 '대호평 예감'이 아니면 섬 포인트가 위험한 것으로 본다 */
const BEHIND_TURNS = 4;
/** 레이스에 이어서 나가는 최대 턴 수. 넘으면 컨디션이 나빠질 수 있다 */
const MAX_STREAK = 2;
/** 외출에서 친구를 이만큼 눌러도 창이 그대로면 함께 갈 수 없는 것으로 본다 */
const FRIEND_TAPS = 3;

/**
 * 능력 상세의 컨디션 목록을 여는 자리. 화면에는 '컨디션' 대신 '상태 | 스킬' 탭이 있다(2026-12 실측).
 * 초록 바탕의 '상태'는 잘 안 읽혀, 가운데를 사이에 두고 마주 보는 '스킬'에서 자리를 잡는다
 */
function conditionTab(lines: readonly TextLine[]): Point | null {
  const all = lines.map((l) => ({ text: l.text.replace(/\s/g, ''), at: l.at }));
  const named = all.find((l) => /컨디션/.test(l.text));
  if (named) return named.at;
  const skill = all.find((l) => l.text === '스킬' && l.at[0] > 0.5);
  return skill && all.some((l) => /적성|성장률/.test(l.text)) ? [1 - skill.at[0], skill.at[1]] : null;
}

export async function runLoop(d: RunnerDeps, signal?: AbortSignal): Promise<Outcome> {
  const { config: c } = d;
  let deck = d.deck;
  const loaded = d.load(deck);
  if (!loaded) return { kind: 'stopped', message: '이 육성마는 수완가 이벤트가 없어요. 다른 육성마로 켜 주세요' };
  let { table, data } = loaded;
  let deckSeen = d.deckSeen;
  /** 육성 중에 켰을 때 능력 상세에서 육성마가 편성과 같은지, 수완가가 벌써 있는지 한 번 본다. 연습은 누르지 않아 못 본다 */
  let verify = !c.practice;
  /** 최종 확인에서 편성을 견줬음. 회차마다 한 번 */
  let compared = false;
  let phase = 'train' as Phase;
  let started = 0;
  let run = null as CurrentRun | null;
  /** 앞에서 멈춘 회차. 첫 메인 화면을 봐야 이어지는지 안다 */
  let saved = d.runLog.load();
  /** 수완가가 없다고 적고 포기하기 전에 멈춘 회차. 그 육성이 그대로 있으면 바로 포기한다 */
  let ended = saved?.done ? saved : null;
  if (ended) saved = null;
  /** 이 회차에 컨티뉴에 쓴 알람 시계. 하루 한 번 무료인 것도 센다 */
  let clocks = saved?.clocks ?? 0;
  let menus = new Map<number, MenuRead>();
  let rest = false;
  /** 데뷔전 뒤: 이번 턴에 할 만한 우정 트레이닝이 없음 */
  let noFriendship = false;
  /** 이 회차의 한 턴에 본 우정도 80 이상인 서포트 수 가운데 가장 큰 것. 훈련에 안 나온 서포트는 못 센다 */
  let bonded = 0;
  /** 섬 포인트가 위험함 */
  let behind = false;
  /** 특훈권이 만료된다는 창을 봄: 이번 턴에 섬 특훈을 한다 */
  let useTicket = false;
  /** 데뷔전 뒤: 레이스도 없어 우정도를 올리는 훈련을 하는 중 / 그런 훈련도 못 함(실패율) */
  let bonding = false;
  let noBonding = false;
  /** 외출에서 친구를 누른 횟수 / 이번 턴에 친구와 외출할 수 없음 */
  let friendTaps = 0;
  let noOuting = false;
  /** 방금 고르려고 누른 훈련 */
  let aimed: { at: number; since: number } | null = null;
  /** 이번 턴에 나갈 레이스가 없음 */
  let noRace = false;
  /** 목표 레이스 날. 다른 날의 레이스 목록에서는 적성에 맞을 때만 나간다 */
  let raceDay = false;
  /** 이벤트를 넘긴 뒤 메인을 아직 못 봄. 대화를 넘기는 탭이 메인의 트레이닝에 닿으면 메인을 건너뛴다 */
  let passed = false;
  /** 섬 특훈처럼 다른 화면과 번갈아 나올 수 있는 등록 화면(then, skip)이 한 턴에 나온 횟수 */
  const repeats = new Map<string, number>();
  /** 이번에 섬 특훈권을 쓰기로 함. 아니면 섬 특훈 화면이 열려도 결정하지 않는다 */
  let island = false;
  /** 수완가 이벤트를 봤고 결과를 아직 확인하지 않음 */
  let waiting = false;
  /** 이벤트의 대화창에서 '수완가'를 읽음 */
  let heard = false;
  /** 능력 상세에서 확인하는 중. tab = 누른 '상태' 탭의 자리, first = 켜고 처음 보는 것 */
  let detail: { looks: number; absent: number; tab: Point | null; first: boolean; turn: number } | null = null;
  /** 확인이 끝나 상세 화면을 닫는 중 */
  let closing: 'notShown' | 'missed' | 'verified' | null = null;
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
    clocks = 0;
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
    trainee: deck.trainee,
  });
  /** 다른 육성마의 기록은 이 육성의 것이 아니다. 앞의 판은 육성마를 적지 않았다: 켤 때의 편성으로 본다 */
  const mine = (r: CurrentRun) => (r.trainee ?? d.deck.trainee) === deck.trainee;
  /** 앞에서 멈춘 회차가 지금 화면의 육성인지 */
  const continues = (r: CurrentRun, turn: number) => mine(r) && turn >= r.turn;
  const nameOf = (id: string) => label(d.cards.find((x) => x.id === id));
  /** 화면의 편성으로 바꾼다 */
  const change = (next: Deck, where: string): Outcome | null => {
    const now = d.load(next);
    if (!now) return stop(`${where}의 육성마(${nameOf(next.trainee)})는 수완가 이벤트가 없어요. 다른 육성마로 켜 주세요`);
    d.log(
      next.trainee === deck.trainee
        ? `${where}에서 서포트가 바뀐 것을 보고 편성을 고쳤어요`
        : `${where}의 육성마가 달라 편성을 고쳤어요: ${nameOf(next.trainee)}`,
    );
    ({ table, data } = now);
    deck = next;
    return null;
  };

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

  const onMain = async (s: MainScreen, px: Pixels): Promise<Outcome | null> => {
    if (phase === 'quit') return tap(s.buttons.menu, 'menu', '메뉴 열기(육성 포기)');
    if (s.turn === null) {
      if (++unread >= UNREAD) return stop('몇 월인지 읽지 못했어요');
      await d.sleep(LOOK_AGAIN);
      return null;
    }
    if (closing === 'verified') {
      closing = null;
      verify = false;
    }
    if (verify) {
      detail ??= { looks: 0, absent: 0, tab: null, first: true, turn: s.turn };
      return tap(s.buttons.detail, 'detail', '능력 상세에서 육성마와 수완가 확인');
    }
    if (ended && !mine(ended)) ended = null;
    if (ended) {
      // 턴이 다르면 사람이 그사이 새로 시작한 육성이다
      const same = s.turn === ended.turn;
      ended = null;
      if (same && !run) {
        if (!d.recipes.some((r) => r.when === 'quit')) return stop('육성 포기 화면이 등록되지 않아 멈췄어요');
        d.log('수완가가 없던 육성이라 포기해요');
        phase = 'quit';
        return tap(s.buttons.menu, 'menu', '메뉴 열기(육성 포기)');
      }
    }
    if (phase === 'start') phase = 'train';
    passed = false;
    island = false;
    friendTaps = 0;
    aimed = null;
    if (!run) {
      const resumed = saved && continues(saved, s.turn);
      if (!resumed && s.turn > c.lastTurn)
        return stop('기한이 지난 육성이에요. 새로 시작한 육성에서 켜 주세요');
      if (saved && !resumed) {
        run = saved;
        finish('check', '끝나기 전에 다른 육성을 시작함');
      }
      run = resumed ? saved! : begin(s.turn);
      if (clocks) run.clocks = clocks;
      saved = null;
      compared = false;
      bonded = 0;
      started++;
      run.shown ||= waiting;
      waiting = run.shown;
      if (!c.practice) d.runLog.save(run);
      d.log(resumed ? '하던 회차를 이어서 해요' : `육성 시작(이번 실행 ${started}번째)`);
    }
    if (run.turn !== s.turn) {
      menus = new Map();
      rest = false;
      noFriendship = false;
      noRace = false;
      useTicket = false;
      bonding = false;
      noBonding = false;
      noOuting = false;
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
      detail ??= { looks: 0, absent: 0, tab: null, first: false, turn: s.turn };
      return tap(s.buttons.detail, 'detail', '능력 상세에서 수완가 확인');
    }
    d.runLog.save(c.practice ? null : run);
    const key = `${run.startedAt}:${s.turn}`;
    raceDay = s.raceDay;
    behind = s.turn > c.lastTurn - BEHIND_TURNS && !d.island.onTrack(px);
    if (s.raceDay) return tap(s.buttons.race, `race:${key}`, `${s.turn}턴: 레이스`);
    if (s.energy === null) {
      if (++unread >= UNREAD) return stop('체력을 읽지 못했어요');
      await d.sleep(LOOK_AGAIN);
      return null;
    }
    unread = 0;
    if (useTicket) return tap(s.buttons.training!, `ticket:${key}`, `${s.turn}턴: 만료될 섬 특훈권 쓰기`);
    const tired = s.energy <= c.restBelow;
    if (s.turn > DEBUT_TURN) {
      if (!noFriendship) return tap(s.buttons.training!, `training:${key}`, `${s.turn}턴: 트레이닝`);
      if (!noRace && streak(run) < MAX_STREAK)
        return tap(s.buttons.race, `race:${key}`, `${s.turn}턴: 우정 트레이닝이 없어 레이스 찾기`);
      const why = noRace ? '나갈 레이스가 없음' : `레이스에 ${MAX_STREAK}턴 이어서 나감`;
      if (!tired && !noBonding) {
        bonding = true;
        return tap(s.buttons.training!, `bonding:${key}`, `${s.turn}턴: 우정도 올리는 훈련(${why}, 체력 ${s.energy})`);
      }
      if (noOuting)
        return tap(s.buttons.rest!, `rest:${key}`, `${s.turn}턴: 휴식(친구와 외출할 수 없음, 체력 ${s.energy})`, AFTER_TURN);
      return tap(
        s.buttons.outing!,
        `outing:${key}`,
        `${s.turn}턴: 외출(${why}, ${tired ? `체력 ${s.energy}` : '실패율이 높음'})`,
        AFTER_TURN,
      );
    }
    return tired || rest
      ? tap(
          s.buttons.rest!,
          `rest:${key}`,
          `${s.turn}턴: 휴식(${tired ? `체력 ${s.energy}` : '실패율이 높음'})`,
          AFTER_TURN,
        )
      : tap(s.buttons.training!, `training:${key}`, `${s.turn}턴: 트레이닝`);
  };

  /** 바로 앞 턴까지 레이스에 이어서 나간 수 */
  const streak = ({ raced = [], turn }: CurrentRun) => {
    let n = 0;
    while (raced.includes(turn - 1 - n)) n++;
    return n;
  };

  const onMenu = async (s: MenuScreen, px: Pixels): Promise<Outcome | null> => {
    island = false;
    // passed: 앞 턴에 본 훈련으로 고르지 않게 메인에서 턴과 체력부터 다시 읽는다
    if (useTicket && phase === 'train' && run && !passed) {
      if (d.island.ticket(px)) {
        island = true;
        return tap(ISLAND, `island:${run.startedAt}:${run.turn}`, `${run.turn}턴: 섬 특훈(특훈권 만료)`);
      }
      useTicket = false;
    }
    if (phase !== 'train' || !run || rest || (noFriendship && !bonding) || passed) return tap(s.back, 'back', '돌아가기');
    // 화면이 늦게 바뀐 것을 못 눌린 것으로 알고 또 누르면 훈련해 버린다
    if (aimed && s.selected !== aimed.at && d.now() - aimed.since < SETTLE) {
      await d.sleep(AFTER_LOOK);
      return null;
    }
    aimed = null;
    menus.set(s.selected, s);
    const key = `${run.startedAt}:${run.turn}`;
    const late = run.turn > DEBUT_TURN;
    const need = late ? TICKET.late : TICKET.early;
    // 반짝이가 숫자를 가릴 수 있어 한 장 더 찍어 같을 때만 쓴다. 다음 화면의 결정은 등록 화면이 누른다
    island = d.island.friends(px) >= need && d.island.friends(await d.device.capture()) >= need;
    if (island)
      return tap(ISLAND, `island:${key}`, `${run.turn}턴: 섬 특훈(우정 ${need}명 이상)`);
    const next = STATS.findIndex((_, i) => !menus.has(i));
    // 고른 훈련을 다시 누르면 훈련해 버린다: 아직 안 본 것은 고른 것이 아니다
    if (next >= 0) return select(s, next, `look:${key}:${next}`, `${STATS[next]} 살펴보기`);
    if (!late) {
      bonded = Math.max(bonded, bondedCount(menus.values()));
      island = bonded < BONDED && d.island.ticket(px);
      if (island)
        return tap(ISLAND, `island:${key}`, `${run.turn}턴: 섬 특훈(우정도 80 이상 ${bonded}명)`);
    }
    const friendly = late && !bonding;
    const best = friendly
      ? chooseFriendship(menus, c.maxFailRate, behind ? OTHERS.behind : OTHERS.normal)
      : chooseTraining(menus, c.maxFailRate);
    if (best === null) {
      if (friendly) noFriendship = true;
      else if (late) [bonding, noBonding] = [false, true];
      else rest = true;
      return tap(s.back, 'back', `할 만한 ${friendly ? '우정 트레이닝' : '훈련'}이 없어 돌아가기`);
    }
    if (best !== s.selected)
      return select(s, best, `pick:${key}:${best}`, `${STATS[best]} 고르기`);
    const m = menus.get(best)!;
    return tap(
      s.buttons[best]!,
      `train:${key}`,
      `${run.turn}턴: ${STATS[best]} 훈련(${friendly ? `우정 ${friendships(m, best)}명, 모두 ${(m.partners?.length ?? 0) + m.extras}명${behind ? ', 섬 포인트 위험' : ''}` : `우정도 80 미만 ${toBond(m)}명`}, 실패율 ${m.failRate}%)`,
      AFTER_TURN,
    );
  };

  /** 지금 고르지 않은 훈련을 고른다 */
  const select = (s: MenuScreen, at: number, key: string, what: string) => {
    if (!c.practice) aimed = { at, since: d.now() };
    return tap(s.buttons[at]!, key, what, AFTER_LOOK);
  };

  const onEvent = async (s: EventScreen): Promise<Outcome | null> => {
    if (phase === 'quit') return null;
    if (phase === 'start') phase = 'train';
    passed = true;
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
    const kind = shrewdEvent(s, table);
    if (kind === 'yes' && !waiting) {
      d.log(`수완가 이벤트가 떴어요: ${s.title}`);
      waiting = true;
    }
    if (run) {
      run.shown ||= kind === 'yes';
      run.unsure ||= kind === 'near' || unreadable(s);
      d.runLog.save(c.practice ? null : run);
    }
    const { index, why, learn } = await chooseEvent(s, table, data);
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

  /** 표에서 못 찾은 육성마 이벤트: 제목을 잘못 읽은 수완가 이벤트일 수 있다 */
  const unreadable = (s: EventScreen) => {
    if (s.band !== 'chara') return false;
    const row = lookup(table, s.title);
    return !row || row.kind === LEARNED.other;
  };

  /** 상세 화면의 이름으로 육성마를 확인하고, 다르면 편성을 고친다. bottom = 이 위에서만 읽는다 */
  const sameTrainee = async (px: Pixels, bottom: number): Promise<Outcome | null> => {
    for (const scale of NAME_SCALES) {
      const who = whoIs(await d.reader.text(px, scale, [0, Math.max(0.1, bottom)]), d.cards, deck.trainee);
      if (who === 'same') return null;
      if (who) return change({ ...deck, trainee: who }, '능력 상세');
    }
    const yes = await d.confirm(
      `화면의 육성마 이름을 읽지 못했어요. 지금 육성마가 ${nameOf(deck.trainee)}인가요? 맞으면 y, 아니면 n`,
    );
    clock = d.now();
    return yes ? null : stop('육성마를 확인하지 못했어요. 육성 시작의 최종 확인 화면에서 켜 주세요');
  };

  /** 최종 확인 화면의 편성이 바뀌었으면 따라간다. TP를 쓰기 전이다 */
  const compareDeck = async (px: Pixels): Promise<Outcome | null> => {
    const now = await d.reader.deck(px);
    if (!now) return null;
    const next = followDeck(deck, deckSeen, now);
    const known = deckSeen?.trainee?.id === now.trainee?.id;
    deckSeen = now;
    const changed = !!next && next.trainee !== deck.trainee;
    // 육성마가 바뀌었거나 그림으로 확실하지 않으면 첫 턴에 이름으로 한 번 더 본다. 앞 회차와 같으면 이미 확인했다
    if (!c.practice) verify = changed || !(now.trainee?.sure || known);
    return next && change(next, '최종 확인 화면');
  };

  /** 능력 상세 창(으로 보이는 화면). 컨디션 목록에 수완가가 있는지 본다 */
  const onDetail = async (px: Pixels): Promise<Outcome | null> => {
    const look = detail!;
    look.looks++;
    // 목록을 열기 전에는 탭을 찾고, 연 뒤에는 컨디션 이름만 읽는다
    const names = look.tab && (await d.reader.conditions(px, look.tab, NAME_LINE_SCALES[look.looks % NAME_LINE_SCALES.length]));
    const lines = names ? [] : await d.reader.text(px, SCALES[look.looks % SCALES.length]);
    // 켜고 처음 볼 때는 이름부터 확인한다. 목록을 연 뒤에 다시 읽힌다
    const has = (!look.first || look.tab) && [...(names ?? []), ...lines.map((l) => l.text)].some(saysShrewd);
    if (has && look.first && !waiting && !(saved && continues(saved, look.turn))) {
      // 얻고 적은 뒤에 다시 켰거나 사람이 키우던 육성이다: 회차로 세지 않는다
      return {
        kind: 'got',
        message: `이미 수완가가 있는 육성이에요${ended ? '. 회차 기록의 마지막 결과를 고쳐 주세요' : ''}`,
      };
    }
    if (has) {
      const text = finish('got', '능력 상세에서 확인');
      return { kind: 'got', message: `수완가를 얻었어요!\n${text}` };
    }
    const tab = look.tab ? null : conditionTab(lines);
    if (tab) {
      // 한 번 눌러 목록을 연다. 이미 열려 있으면 눌러도 그대로다
      look.tab = tab;
      if (look.first) {
        const o = await sameTrainee(px, tab[1] - NAME_ABOVE);
        if (o) return o;
      }
      return tap(tab, 'condition', '컨디션(상태) 열기');
    }
    look.absent = names && !names.some(maybeShrewd) ? look.absent + 1 : 0;
    if (look.first && look.tab && (look.absent >= ABSENT || look.looks >= DETAIL_LOOKS)) {
      // 목록을 못 읽었어도 이어 간다: 중간부터 켠 육성은 포기하기 전에 상세를 다시 본다
      if (look.absent < ABSENT) d.log('수완가가 벌써 있는지는 읽지 못했어요');
      detail = null;
      closing = 'verified';
      return null;
    }
    if (!look.first && look.absent >= ABSENT) return absent();
    if (look.looks < DETAIL_LOOKS) {
      await d.sleep(LOOK_AGAIN);
      return null;
    }
    if (look.first) return stop('능력 상세를 읽지 못했어요. 육성 시작의 최종 확인 화면에서 켜 주세요');
    const text = finish('check', '능력 상세에서 컨디션을 못 읽음');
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
        '능력 상세에서 수완가를 못 찾았어요. 화면에 수완가가 정말 없나요? 없으면 y, 있으면 n',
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
      if (recipe.noRace) noRace = true;
      if (recipe.useTicket) useTicket = true;
      if (recipe.outing) {
        const ok =
          recipe.outing === 'friend'
            ? friendTaps++ < FRIEND_TAPS
            : recipe.outing === 'confirm' && friendTaps > 0;
        if (!ok) {
          // 아직 메인을 못 봤으면(이 창에서 켬) 돌아가서 처음부터 고른다
          noOuting = !!run;
          const o = await tap(recipe.cancel!, `cancel:${recipe.name}`, '친구와 가는 외출이 아니어서 취소');
          if (o) return o;
          continue;
        }
      }
      let what = recipe.name;
      if (recipe.clock) {
        // 창이 아직 안 닫혀 다시 누르는 것은 새로 쓰는 것이 아니다
        const again = recipe.clock === 'confirm' && last.key === `screen:${recipe.name}`;
        if (!again && clocks >= c.maxClocks) {
          const o = await tap(recipe.cancel!, `cancel:${recipe.name}`, `알람 시계를 더 쓰지 않고 넘어가기(${clocks}/${c.maxClocks}개 씀)`);
          if (o) return o;
          continue;
        }
        if (recipe.clock === 'confirm') {
          if (!again) {
            clocks++;
            const now = run ?? saved;
            if (now && !c.practice) d.runLog.save(Object.assign(now, { clocks }));
          }
          what += `(이 회차 ${clocks}/${c.maxClocks}개)`;
        }
      }
      if (recipe.raceList && run) {
        if (!raceDay && !d.raceFits(px)) {
          noRace = true;
          const o = await tap(LIST_BACK, 'race-back', '적성에 맞는 레이스가 없어 돌아가기');
          if (o) return o;
          continue;
        }
        run.raced = [...new Set([...(run.raced ?? []), run.turn])];
        if (!c.practice) d.runLog.save(run);
      }
      if ((recipe.then || recipe.skip) && !c.practice) {
        // 사이에 다른 화면이 끼어 같은 자리 세기로는 못 막는다
        const key = `${recipe.name}:${run?.startedAt}:${run?.turn}`;
        const times = (repeats.get(key) ?? 0) + 1;
        repeats.set(key, times);
        if (times > SAME_TAP) {
          if (run) d.runLog.save(run);
          return stop(`눌러도 같은 화면이 다시 나와요: ${recipe.name}`);
        }
      }
      // 훈련 고르기를 두 번 누르면 훈련해 버린다: 화면이 다 바뀔 때까지 기다린다
      const o =
        recipe.skip && !island && !useTicket
          ? await tap(recipe.skip, `skip:${recipe.name}`, `${recipe.name} 대신 훈련 살펴보기`, AFTER_TURN)
          : await tap(recipe.tap, `screen:${recipe.name}`, what);
      if (o) return o;
      if (recipe.then && !c.practice) {
        island = recipe.then.every((v, i) => Math.abs(v - ISLAND[i]!) < 0.01);
        await d.device.tap(recipe.then);
        await d.sleep(AFTER_TAP);
      }
      continue;
    }
    const s = await d.reader.read(px, { dialog: waiting && !detail });
    if (s.kind !== 'unknown') unknownSince = null;
    if (s.kind !== 'event') seen = '';
    let out: Outcome | null = null;
    if (s.kind === 'main') out = await onMain(s, px);
    else if (s.kind === 'menu') out = await onMenu(s, px);
    else if (s.kind === 'event') out = await onEvent(s);
    else if (s.kind === 'start') {
      if (run) return stop('육성하던 중에 시작 화면이 나왔어요');
      if (!compared) {
        compared = true;
        const o = await compareDeck(px);
        if (o) return o;
      }
      phase = 'start';
      if (saved && !c.practice) finish('check', '끝나기 전에 다른 육성을 시작함');
      // 앞 회차는 포기했다. 여기부터 새 회차다
      if (!c.practice) d.runLog.save(null);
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
      // 하던 회차 없이 홈이나 편성 화면에서 켰을 때도 같다
      if ((phase === 'quit' || (!run && !saved)) && d.recipes.some((r) => r.when === 'start' && r.matches(px))) {
        phase = 'start';
        // 앞 회차는 포기했다. 여기부터 새 회차다
        if (!c.practice) d.runLog.save(null);
      }
      unknownSince ??= d.now();
      if (!c.practice && d.now() - unknownSince >= UNKNOWN_MS) {
        // 메인을 아직 못 봤으면(run 없음) 앞에서 멈춘 회차의 기록을 지우지 않는다
        if (run) d.runLog.save(run);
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
