import fs from 'node:fs';

export interface Config {
  /** adb 실행 파일 */
  adb: string;
  /** 기기가 여러 대일 때 `adb devices`의 이름. 에뮬레이터는 "127.0.0.1:5555" 같은 주소 */
  serial: string | null;
  /** 연습: 누를 곳을 알려 주기만 하고 게임을 누르지 않는다 */
  practice: boolean;
  /** 이만큼 육성하면 멈춘다(TP를 그만큼 쓴다) */
  maxRuns: number;
  /** 이 턴까지 수완가 이벤트를 기다린다. 24 = 주니어 12월 후반 */
  lastTurn: number;
  /** 체력이 이보다 낮거나 같으면 쉰다 */
  restBelow: number;
  /** 실패율(%)이 이보다 높은 훈련은 하지 않는다 */
  maxFailRate: number;
  /** 알림을 함께 보낼 주소(ntfy 등). 없으면 PC와 기기에만 알린다 */
  notifyUrl: string | null;
}

const DEFAULTS: Config = {
  adb: 'adb',
  serial: null,
  practice: true,
  maxRuns: 10,
  lastTurn: 24,
  restBelow: 50,
  maxFailRate: 10,
  notifyUrl: null,
};

export function loadConfig(file = 'config.json'): Config {
  if (!fs.existsSync(file))
    throw new Error('config.json이 없어요. config.example.json을 복사해 고쳐 주세요');
  const raw = { ...DEFAULTS, ...(JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Config>) };
  for (const k of ['maxRuns', 'lastTurn', 'restBelow', 'maxFailRate'] as const)
    if (!Number.isFinite(raw[k])) throw new Error(`config.json의 ${k}는 숫자여야 해요`);
  return raw;
}
