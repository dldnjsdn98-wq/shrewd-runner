import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import sharp from 'sharp';
import { chooseLimits, loadConfig } from './config.ts';
import { givesShrewd } from './choices.ts';
import { label, resolveDeck, search, type Deck } from './deck.ts';
import { adbDevice } from './device.ts';
import { addRow, parseTable, writeTable, type EventTable } from './event-table.ts';
import { notifyPc } from './notify.ts';
import { loadIsland } from './island.ts';
import { raceFits } from './race.ts';
import { createReader } from './reader.ts';
import { loadRecipes } from './recipes.ts';
import { fileRunLog } from './run-log.ts';
import { runLoop } from './runner.ts';
import { cards, loadUmaData, ROOT, supports, type UmaData } from './uma-data.ts';

const at = (...p: string[]) => path.join(ROOT, ...p);
const SCREENS = at('screens');
const [command = 'help', ...args] = process.argv.slice(2);

const DECK = at('deck.json');
const savedDeck = (): Deck | null =>
  fs.existsSync(DECK) ? (JSON.parse(fs.readFileSync(DECK, 'utf8')) as Deck) : null;

const tableFile = (trainee: string) => at('events', `${trainee}.md`);
/** 이벤트 표. 없으면 만들고, again이면 사람이 고친 번호와 더한 줄을 남기고 다시 만든다 */
function eventTable({ trainee }: Deck, data: UmaData, again = false) {
  const file = tableFile(trainee);
  const old = fs.existsSync(file) ? parseTable(fs.readFileSync(file, 'utf8')) : null;
  if (!old || again) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      writeTable(data.events, label(cards().find((x) => x.id === trainee)), old),
    );
    console.log(`이벤트 표를 만들었어요: ${file}`);
  }
  return parseTable(fs.readFileSync(file, 'utf8'));
}
const dataOf = (deck: Deck) => loadUmaData(deck.trainee, deck.supports.filter(Boolean));

function card(word: string) {
  if (!word.trim()) throw new Error('이름을 적어 주세요. 예: pnpm card 라이스');
  for (const c of search(cards(), word)) {
    const event = loadUmaData(c.id, []).events.all.find(
      (e) => e.owner.kind === 'chara' && givesShrewd(e.event),
    );
    console.log(
      `육성마 ${label(c)}  ${event ? `수완가: ${event.event.nameKo}` : '수완가 이벤트 없음'}`,
    );
  }
  for (const s of search(supports(), word)) console.log(`서포트 ${label(s)}`);
}

async function shot(name: string) {
  if (!/^[\p{L}\p{N}_-]+$/u.test(name)) throw new Error('이름을 적어 주세요. 예: pnpm shot 포기확인');
  const px = await adbDevice(loadConfig(at('config.json'))).capture();
  const file = path.join(SCREENS, `${name}.png`);
  fs.mkdirSync(SCREENS, { recursive: true });
  await sharp(Buffer.from(px.data.buffer, px.data.byteOffset, px.data.length), {
    raw: { width: px.width, height: px.height, channels: 4 },
  })
    .png()
    .toFile(file);
  console.log(`저장했어요: ${file}`);
}

async function check() {
  const config = loadConfig(at('config.json'));
  const deck = savedDeck();
  if (deck) {
    const star = eventTable(deck, dataOf(deck)).rows.find((r) => r.shrewd);
    console.log(`지난번 육성마: ${label(cards().find((x) => x.id === deck.trainee))}`);
    console.log(star ? `수완가 이벤트: ${star.title} (${star.pick}번)` : '수완가 이벤트가 없어요');
  }
  const recipes = await loadRecipes(SCREENS);
  console.log(`등록한 화면: ${recipes.map((r) => r.name).join(', ') || '없음'}`);
  const px = await adbDevice(config).capture();
  const reader = createReader();
  try {
    const t = performance.now();
    const s = await reader.read(px);
    const known = recipes.find((r) => r.matches(px));
    console.log(`지금 화면(${Math.round(performance.now() - t)}ms): ${known?.name ?? s.kind}`);
    console.log(JSON.stringify(s, null, 2));
  } finally {
    await reader.dispose();
  }
}

async function run() {
  const config = loadConfig(at('config.json'));
  const device = adbDevice(config);
  const reader = createReader();
  // 자동 실행처럼 물을 수 없으면 읽은 것이나 지난번 것을 그대로 쓴다
  const input = process.stdin.isTTY
    ? createInterface({ input: process.stdin, output: process.stdout })
    : null;
  const abort = new AbortController();
  const onStop = () => {
    console.log('\n멈추는 중이에요');
    abort.abort();
  };
  // 입력을 받는 동안에는 Ctrl+C가 readline으로 온다
  process.once('SIGINT', onStop);
  input?.once('SIGINT', onStop);
  const ask = input && ((q: string) => input.question(q, { signal: abort.signal }));
  const tell = (title: string, body: string) =>
    Promise.all([notifyPc(title, body, config.notifyUrl), device.notify(title, body)]);
  const runLog = fileRunLog(at('logs'));
  const log = (line: string) => {
    const text = `${new Date().toLocaleTimeString('ko-KR', { hour12: false })}  ${line}`;
    console.log(text);
    if (!config.practice) runLog.note(text);
  };

  let title = '수완가 노리기';
  let message: string;
  try {
    const deckSeen = await reader.deck(await device.capture());
    const deck = await resolveDeck(
      { cards: cards(), supports: supports(), ask, log: console.log },
      deckSeen,
      savedDeck(),
    );
    let learned: { file: string; table: EventTable } | null = null;
    const load = (next: Deck) => {
      const data = dataOf(next);
      const table = eventTable(next, data);
      if (!table.rows.some((r) => r.shrewd)) return null;
      fs.writeFileSync(DECK, JSON.stringify(next, null, 2));
      learned = { file: tableFile(next.trainee), table };
      return { table, data };
    };
    if (!load(deck)) throw new Error('이 육성마는 수완가 이벤트가 없어요. 다른 육성마로 켜 주세요');
    const limits = ask && !config.practice ? await chooseLimits(ask, config) : config;
    log(config.practice ? '연습: 게임을 누르지 않아요' : `시작해요(최대 ${limits.maxRuns}회차, 알람 시계는 회차마다 ${limits.maxClocks}개까지). 멈추려면 Ctrl+C`);
    const out = await runLoop(
      {
        config: limits,
        device,
        reader,
        recipes: await loadRecipes(SCREENS),
        island: await loadIsland(SCREENS),
        raceFits,
        deck,
        deckSeen,
        cards: cards(),
        load,
        learn(row) {
          if (!learned) return;
          const { file, table } = learned;
          table.rows.push(row);
          fs.writeFileSync(file, addRow(fs.readFileSync(file, 'utf8'), row));
        },
        async confirm(question) {
          if (!ask) return null;
          await tell('확인이 필요해요', question);
          for (;;) {
            const a = (await ask(`${question}: `)).trim().toLowerCase();
            if (a === 'y' || a === 'n') return a === 'y';
          }
        },
        runLog,
        log,
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        now: Date.now,
      },
      abort.signal,
    );
    ({ message } = out);
    if (out.kind === 'got') title = '수완가 획득';
    else if (out.kind === 'check') title = '확인이 필요해요';
  } catch (e) {
    message = e instanceof Error ? e.message : String(e);
  } finally {
    input?.close();
    await reader.dispose();
  }
  if (abort.signal.aborted) return;
  log(message);
  await tell(title, message);
}

const commands: Record<string, () => void | Promise<void>> = {
  card: () => card(args.join(' ')),
  events: () => {
    const deck = savedDeck();
    if (!deck) throw new Error('편성을 아직 몰라요. pnpm start를 먼저 실행하세요');
    eventTable(deck, dataOf(deck), true);
  },
  shot: () => shot(args[0] ?? ''),
  check,
  run,
  help: () => console.log('pnpm card | events | check | shot | start. 자세한 것은 README.md'),
};
try {
  await (commands[command] ?? commands.help!)();
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
}
