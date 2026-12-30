/**
 * 회차 기록(logs/회차기록.md). 표의 줄이 원본이고 누적은 줄에서 다시 센다: 사람이 결과를 고치면 누적도 따라간다.
 * 진행 중인 회차는 logs/진행중.json에 두어, 멈췄다 다시 켜도 같은 회차로 잇는다
 */
import fs from 'node:fs';
import path from 'node:path';

export const RESULTS = {
  notShown: '이벤트 미등장',
  missed: '이벤트 등장, 획득 실패',
  got: '이벤트 등장, 획득',
  check: '확인 필요',
} as const;
export type Result = keyof typeof RESULTS;

/** 진행 중인 회차 */
export interface CurrentRun {
  startedAt: string;
  /** 프로그램이 돈 시간. 멈춰 둔 시간은 넣지 않는다 */
  ms: number;
  turn: number;
  /** 수완가 이벤트를 봤는지 */
  shown: boolean;
  /** 수완가 이벤트를 놓쳤을 수 있음 */
  unsure: boolean;
}
export interface LogRow {
  startedAt: string;
  time: string;
  result: string;
  turn: string;
  note: string;
}

export const duration = (ms: number): string => {
  const s = Math.round(ms / 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
};
const seconds = (t: string) => t.split(':').reduce((n, v) => n * 60 + Number(v), 0);
const kst = (iso: string) =>
  new Date(iso).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(0, 16);

export function parseLog(md: string): LogRow[] {
  return md.split(/\r?\n/).flatMap((line): LogRow[] => {
    const c = line.split('|').map((x) => x.trim());
    return /^\d+$/.test(c[1] ?? '')
      ? [{ startedAt: c[2]!, time: c[3]!, result: c[4]!, turn: c[5]!, note: c[6] ?? '' }]
      : [];
  });
}

export function summary(rows: readonly LogRow[]): string {
  const total = rows.reduce((n, r) => n + (seconds(r.time) || 0), 0);
  const counts = Object.values(RESULTS).map(
    (name) => `${name} ${rows.filter((r) => r.result === name).length}회`,
  );
  return [
    `총 ${rows.length}회`,
    `총 시간 ${duration(total * 1000)}`,
    `평균 ${duration(rows.length ? (total * 1000) / rows.length : 0)}`,
    ...counts,
  ].join(' · ');
}

export const formatLog = (rows: readonly LogRow[]): string =>
  [
    '# 회차 기록',
    '',
    `누적: ${summary(rows)}`,
    '',
    '`확인 필요`는 결과를 직접 보고 고쳐 주세요. 다음 회차를 적을 때 누적을 다시 세요.',
    '',
    '| 회차 | 시작 | 걸린 시간 | 수완가 | 끝난 턴 | 비고 |',
    '|---|---|---|---|---|---|',
    ...rows.map(
      (r, i) => `| ${i + 1} | ${r.startedAt} | ${r.time} | ${r.result} | ${r.turn} | ${r.note} |`,
    ),
    '',
  ].join('\n');

export interface RunLog {
  /** 상세 화면에서 '수완가 없음'을 바르게 읽는 것을 사람이 한 번 확인했는지 */
  trusted(): boolean;
  trust(): void;
  load(): CurrentRun | null;
  save(run: CurrentRun | null): void;
  /** 회차를 적고 누적 줄을 돌려준다 */
  finish(run: CurrentRun, result: Result, note?: string): { no: number; line: string; total: string };
}

export function fileRunLog(dir: string): RunLog {
  const table = path.join(dir, '회차기록.md');
  const current = path.join(dir, '진행중.json');
  // 쓰다가 꺼져도 앞의 기록을 잃지 않게 옮겨 쓴다
  const write = (file: string, text: string) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(`${file}.tmp`, text);
    fs.renameSync(`${file}.tmp`, file);
  };
  const save = (run: CurrentRun | null) =>
    run ? write(current, JSON.stringify(run)) : fs.rmSync(current, { force: true });
  const checked = path.join(dir, '상세 화면 확인함');
  return {
    trusted: () => fs.existsSync(checked),
    trust: () => write(checked, ''),
    load: () =>
      fs.existsSync(current)
        ? (JSON.parse(fs.readFileSync(current, 'utf8')) as CurrentRun)
        : null,
    save,
    finish(run, result, note = '') {
      const rows = fs.existsSync(table) ? parseLog(fs.readFileSync(table, 'utf8')) : [];
      const row: LogRow = {
        startedAt: kst(run.startedAt),
        time: duration(run.ms),
        result: RESULTS[result],
        turn: String(run.turn || '-'),
        note: note.replaceAll('|', '/'),
      };
      rows.push(row);
      write(table, formatLog(rows));
      save(null);
      return {
        no: rows.length,
        line: `${rows.length}회차 · ${row.time} · ${row.result}`,
        total: summary(rows),
      };
    },
  };
}
