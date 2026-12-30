/** 화면 한 장 → 지금 어떤 화면이고 누를 자리가 어디인지. 앞의 화면을 기억하지 않는다 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createWorker } from 'tesseract.js';
import {
  loadPhoneProfiles,
  loadScreenProfiles,
  localAnalyzer,
  mergeProfiles,
  trainingHudRecognizer,
  trainingStartRecognizer,
  trainingMenuRecognizer,
  trainingSpotsRecognizer,
  type AnalyzedFrame,
  type RecognitionEvent,
  type RecognizerContext,
} from '@uma/capture';
import { isBeforeDebut, parseTrainingDate, DEBUT_TURN } from '@uma/domain/training';
import type { TrainingPartner } from '@uma/schema/capture';
import {
  binarizeForOcr,
  binarizeWhitish,
  colorDistance,
  createFrameAnalyzer,
  createPooledOrbMatcher,
  createTesseractOcr,
  cropRgba,
  findLightBands,
  inkOnGreenBand,
  meanColor,
  resizeRgba,
  resolveOpenCv,
  type FrameInfo,
  type OcrEngine,
  type OpenCv,
  type OrbTemplateView,
  type Rect,
  type RgbaImage,
  type TesseractCreateWorker,
} from '@uma/vision';
import type { Pixels, Point } from './device.ts';
import { UMA } from './uma-data.ts';

export interface MainScreen {
  kind: 'main';
  dateText: string | null;
  /** 1 = 주니어 1월 전반, 24 = 주니어 12월 후반. 못 읽었으면 null */
  turn: number | null;
  energy: number | null;
  /** 레이스만 할 수 있는 날 */
  raceDay: boolean;
  buttons: { rest: Point | null; training: Point | null; race: Point; menu: Point; detail: Point; outing: Point | null };
}
export interface MenuScreen {
  kind: 'menu';
  /** 지금 고른 훈련(0~4). 이것을 다시 누르면 훈련한다 */
  selected: number;
  gains: (number | null)[];
  failRate: number | null;
  partners: TrainingPartner[] | null;
  /** 우정 게이지가 없는 얼굴(덱에 없는 우마무스메) 수. 게이지가 달린 얼굴 아래에 이어진다 */
  extras: number;
  /** 스피드·스태미나·파워·근성·지능 */
  buttons: Point[];
  back: Point;
}
export interface EventScreen {
  kind: 'event';
  band: 'support' | 'chara' | 'scenario';
  title: string;
  choices: Point[];
  /** 선택지 글자. 느려서 필요할 때만 읽는다 */
  readLabels(): Promise<string[]>;
  /** 선택지가 없을 때 대화창의 글자 */
  dialog: string;
  /** 대화를 넘길 자리 */
  next: Point;
}
export type Screen =
  | MainScreen
  | MenuScreen
  | EventScreen
  | { kind: 'start'; start: Point }
  | { kind: 'unknown' };

/** 확실하지 않은 칸은 sure가 false, 못 읽은 칸은 null */
export type SlotRead = { id: string; sure: boolean } | null;
export interface DeckRead {
  trainee: SlotRead;
  supports: SlotRead[];
}
export interface TextLine {
  text: string;
  at: Point;
}
export interface ReadOptions {
  /** 대화창도 읽는다(수완가 이벤트의 결과를 볼 때) */
  dialog?: boolean;
}
export interface Reader {
  read(px: Pixels, o?: ReadOptions): Promise<Screen>;
  /** 육성 시작 확인 화면의 육성마와 서포트. 그 화면이 아니면 null */
  deck(px: Pixels): Promise<DeckRead | null>;
  /** 화면의 모든 글자. scale을 달리하면 놓치는 글자가 다르다. rows(위, 아래 비율)를 주면 그 사이만 읽는다 */
  text(px: Pixels, scale?: number, rows?: readonly [number, number]): Promise<TextLine[]>;
  /**
   * 능력 상세의 '상태' 목록에 있는 컨디션 이름들. tab = '상태' 탭의 자리.
   * 목록이 안 열렸거나 이름 하나라도 못 읽었거나 목록이 더 이어지면 null: 없다고 말할 수 없다
   */
  conditions(px: Pixels, tab: Point, scale?: number): Promise<string[] | null>;
  dispose(): Promise<void>;
}

/**
 * 컨디션 목록의 자리(화면 가운데와 '상태' 탭에서 잰 거리, 열 폭 단위. 태블릿 실측).
 * 이름은 주황 칸 위쪽의 흰 글씨라 화면째 읽으면 잘 놓친다. 칸을 색으로 찾아 이름 줄만 읽는다
 */
const LIST = { from: 0.052, to: 0.65, probe: 0.4, left: -0.44, width: 0.6, gap: 0.012, card: 0.09, name: [0.008, 0.062], tab: -0.15 } as const;
type Rgb = readonly [number, number, number];
const isOrange = ([r, g, b]: Rgb) => r > 225 && g > 110 && g < 185 && b < 125;
const isTabGreen = ([r, g, b]: Rgb) => g > 150 && g - r > 40 && g - b > 90;
/** 목록의 바탕: 밝은 회색 */
const isEmpty = ([r, g, b]: Rgb) => Math.min(r, g, b) > 215 && Math.max(r, g, b) - Math.min(r, g, b) < 14;

const require = createRequire(import.meta.url);

export function nodeOcr(): OcrEngine {
  const langPath = fs.mkdtempSync(path.join(os.tmpdir(), 'shrewd-ocr-'));
  for (const lang of ['kor', 'eng'])
    fs.copyFileSync(
      path.join(
        path.dirname(require.resolve(`@tesseract.js-data/${lang}/package.json`)),
        `4.0.0_best_int/${lang}.traineddata.gz`,
      ),
      path.join(langPath, `${lang}.traineddata.gz`),
    );
  return createTesseractOcr({
    createWorker: createWorker as unknown as TesseractCreateWorker,
    workerOptions: { langPath, gzip: true, cachePath: os.tmpdir(), cacheMethod: 'none' },
  });
}

/** 게임 화면의 가운데 9:16 열과 화면 아래 끝. 단추는 이 열에 붙어 있다 */
function column({ area, width, height }: FrameInfo) {
  const unit = Math.min(area.width, (area.height * 9) / 16);
  const left = area.x + (area.width - unit) / 2;
  const bottom = area.y + area.height;
  return {
    unit,
    left,
    /** 열 폭 단위(x는 왼쪽에서, up은 아래에서 위로) → 화면 비율 */
    at: (x: number, up: number): Point => [
      (left + x * unit) / width,
      (bottom - up * unit) / height,
    ],
    px: (x: number, up: number): readonly [number, number] => [left + x * unit, bottom - up * unit],
  };
}

const GREEN = [125, 202, 38] as const;
const CYAN = [39, 191, 213] as const;
/** 육성 메인의 단추 색으로 배치를 안다(태블릿·폴드 실측) */
const MAIN = {
  normal: [
    { x: 0.085, up: 0.355, color: GREEN },
    { x: 0.755, up: 0.355, color: CYAN },
    { x: 0.31, up: 0.165, color: [252, 175, 13] },
  ],
  // 트레센섬 단추는 시나리오마다 다르다: 가운데 레이스 단추의 분홍 띠를 본다
  race: [
    { x: 0.085, up: 0.232, color: CYAN },
    { x: 0.33, up: 0.232, color: [252, 100, 143] },
  ],
} as const;
const BANDS = {
  support: [53, 156, 245],
  chara: [247, 117, 164],
  scenario: [115, 209, 27],
} as const;

/** 훈련 화면 오른쪽의 얼굴 칸(@uma/capture의 training-partners와 같은 자리)과 교복 리본이 있는 아래쪽 */
const FACE = { right: 0.1075, top: 0.333, pitch: 0.1595, max: 5 };
const BOW = { half: 0.03, from: 0.04, to: 0.062, min: 0.02 };
/** 게이지 없는 얼굴은 모두 교복이라 보라색 리본으로 센다. 기록 34장에서 있으면 0.046 이상, 없으면 0 */
function countExtras(px: Pixels, { area }: FrameInfo, from: number): number {
  const unit = Math.min(area.width, (area.height * 9) / 16);
  const cx = area.x + area.width - FACE.right * unit;
  let k = from;
  for (; k < FACE.max; k++) {
    const cy = area.y + (FACE.top + k * FACE.pitch) * unit;
    let [hit, all] = [0, 0];
    for (let y = Math.round(cy + BOW.from * unit); y <= cy + BOW.to * unit; y++)
      for (let x = Math.round(cx - BOW.half * unit); x <= cx + BOW.half * unit; x++) {
        const i = (y * px.width + x) * 4;
        const [r, g, b] = [px.data[i]!, px.data[i + 1]!, px.data[i + 2]!];
        all++;
        if (b > 70 && b < 200 && b - g > 25 && b - r > 15 && r < 150 && r >= g - 4) hit++;
      }
    if (hit / all < BOW.min) break;
  }
  return k - from;
}

const crop = (img: RgbaImage, r: Rect): RgbaImage => {
  const x = Math.max(0, Math.round(r.x));
  const y = Math.max(0, Math.round(r.y));
  return cropRgba(img, {
    x,
    y,
    width: Math.max(1, Math.min(img.width - x, Math.round(r.width))),
    height: Math.max(1, Math.min(img.height - y, Math.round(r.height))),
  });
};
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const center = (r: Rect, { width, height }: FrameInfo): Point => [
  (r.x + r.width / 2) / width,
  (r.y + r.height / 2) / height,
];

/**
 * 폰은 위쪽의 상태 표시줄 자리를 게임이 비워 둔다. 비율이 기기마다 달라 여러 자리를 주고 화면이 맞는 것을 쓴다.
 * 넓은 화면(태블릿)에는 없다
 */
const INSETS = [0.01, 0.02, 0.03, 0.04, 0.05, 0.06].map(
  (v): [number, number, number, number] => [0, v, 1, 1 - v],
);
const TALL = 1.8;

/** 카드 그림의 특징점(인자 공방이 만들어 둔 것) */
function readTemplates(kind: string): OrbTemplateView[] {
  const file = path.join(UMA, `packages/assets/vision/orb-${kind}`);
  const { items } = JSON.parse(fs.readFileSync(`${file}.json`, 'utf8')) as {
    items: { id: string; count: number; offset: number }[];
  };
  const buf = fs.readFileSync(`${file}.bin`);
  const bin = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
  return items.map((it) => ({
    id: it.id,
    count: it.count,
    points: new Float32Array(bin, it.offset, it.count * 2),
    descriptors: new Uint8Array(bin, it.offset + it.count * 8, it.count * 32),
  }));
}
/** 대표 후보의 점수가 이보다 낮으면 사람에게 확인받는다 */
const SURE = 0.8;

export function createReader(): Reader {
  const ocr = nodeOcr();
  // 카드 그림은 대조하지 않는다
  const analyzer = localAnalyzer(
    createFrameAnalyzer({
      matcher: { match: async () => ({ groups: [], scale: 1, keypoints: 0 }), dispose() {} },
      templates: async () => [],
    }),
  );
  const profiles = mergeProfiles(loadScreenProfiles(), loadPhoneProfiles());
  const ctx: RecognizerContext = {
    analyzer,
    ocr,
    signal: new AbortController().signal,
    options: {},
  };
  let index = 0;
  const frameOf = (px: Pixels) => ({
    index,
    at: index * 500,
    width: px.width,
    height: px.height,
    pixels: { ...px },
  });
  const options = (px: Pixels) => ({
    profiles,
    areaCandidates: px.height / px.width >= TALL ? INSETS : [],
  });

  const line = async (img: RgbaImage) => {
    const r = await ocr.recognize(img, { psm: 7 });
    const conf = r.lines.reduce((n, l) => n + l.confidence, 0) / Math.max(1, r.lines.length);
    return { text: clean(r.text), conf };
  };
  /** 색 띠 위의 흰 제목 */
  const readTitle = async (img: RgbaImage) => {
    const green = inkOnGreenBand(img);
    if (green) {
      const { text } = await line(green);
      if (text) return text;
    }
    const [a, b] = [await line(binarizeForOcr(img)), await line(binarizeWhitish(img))];
    return b.conf > a.conf ? b.text : a.text;
  };

  async function readEvent(px: Pixels, info: FrameInfo, o: ReadOptions): Promise<Screen> {
    const { layout, area } = info;
    const at = ([x, y, w, h]: readonly [number, number, number, number]): Rect => ({
      x: area.x + x * area.width,
      y: area.y + y * area.height,
      width: w * area.width,
      height: h * area.height,
    });
    const { title, choice0, choice1 } = layout?.regions ?? {};
    const probe = layout?.probes.at(-1);
    if (!title || !choice0 || !choice1 || !probe) return { kind: 'unknown' };
    const color = meanColor(crop(px, at(probe.at)));
    const [band] = (Object.keys(BANDS) as (keyof typeof BANDS)[]).sort(
      (a, b) => colorDistance(color, BANDS[a]) - colorDistance(color, BANDS[b]),
    );
    // 선택지: 칸 위아래에서 단추 높이만 한 밝은 띠
    const { left, unit, at: up } = column(info);
    const [c0, c1] = [at(choice0), at(choice1)];
    const step = c1.y - c0.y;
    const top = Math.max(area.y, c0.y - 2.5 * step);
    const low = Math.min(area.y + area.height, c1.y + c1.height + 3 * step);
    const window: Rect = { x: left + unit * 0.03, y: top, width: unit * 0.94, height: low - top };
    const rows = findLightBands(crop(px, window), {
      minHeight: Math.max(3, Math.round(c0.height * 0.3)),
    })
      // 단추 안의 그림이 띠를 가를 수 있다(터커 씨의 포상!의 Pt: 3px). 단추 사이는 이보다 훨씬 넓다
      .reduce<{ y: number; height: number }[]>((all, b) => {
        const prev = all.at(-1);
        if (prev && b.y - (prev.y + prev.height) <= c0.height * 0.15)
          prev.height = b.y + b.height - prev.y;
        else all.push({ y: b.y, height: b.height });
        return all;
      }, [])
      .filter((b) => b.height >= c0.height * 0.6)
      .filter((b) => b.height <= c0.height * 2.2)
      .slice(0, 5)
      .map((b): Rect => ({ x: c0.x, y: window.y + b.y, width: c0.width, height: b.height }));
    // 단추는 같은 간격으로 놓인다. 결과 줄(힌트 이름)과 대화창은 간격이 다르다
    const even = rows.every(
      (r, i) => !i || Math.abs(r.y - rows[i - 1]!.y - step) <= step * 0.2,
    );
    const choices = rows.length >= 2 && even ? rows : [];
    let dialog = '';
    if (o.dialog && !choices.length) {
      const y = c1.y + 0.8 * step;
      const box = crop(px, {
        x: area.x + area.width * 0.05,
        y,
        width: area.width * 0.9,
        height: Math.min(area.y + area.height, c1.y + 4 * step) - y,
      });
      // 작은 화면에서도 읽히게 키운다
      dialog = clean((await ocr.recognize(binarizeForOcr(box, box.height * 2), { psm: 6 })).text);
    }
    return {
      kind: 'event',
      band: band!,
      title: await readTitle(crop(px, at(title))),
      choices: choices.map((r) => center(r, info)),
      async readLabels() {
        const labels: string[] = [];
        for (const r of choices) labels.push((await line(binarizeForOcr(crop(px, r)))).text);
        return labels;
      },
      dialog,
      next: up(0.5, 0.45),
    };
  }

  async function readTraining(px: Pixels, info: FrameInfo): Promise<Screen> {
    const col = column(info);
    const matches = (marks: (typeof MAIN)[keyof typeof MAIN]) =>
      marks.every(({ x, up, color }) => {
        const size = 0.012 * col.unit;
        const [cx, cy] = col.px(x, up);
        const at: Rect = { x: cx - size / 2, y: cy - size / 2, width: size, height: size };
        return colorDistance(meanColor(crop(px, at)), color) <= 40;
      });
    const normal = matches(MAIN.normal);
    const race = !normal && matches(MAIN.race);
    if (normal || race) {
      const hud = trainingHudRecognizer();
      const frame: AnalyzedFrame = { index: index++, at: index * 500, info, kindChanged: true };
      const read = (await hud.recognize(frame, ctx)).find((e) => e.type === 'training-hud');
      const turnOf = (text: string | null) =>
        race && isBeforeDebut(text)
          ? DEBUT_TURN
          : (parseTrainingDate(text, null, read?.turnsLeft)?.turn ?? null);
      let dateText = read?.dateText ?? null;
      const slot = info.layout?.regions?.['date'];
      // 배경에 따라 띠의 테두리가 까만 줄로 남아 글자를 통째로 놓친다. 크기를 바꾸면 읽힌다(2026-12 실측)
      if (turnOf(dateText) === null && slot) {
        const [x, y, w, h] = slot;
        const { area } = info;
        const img = crop(px, {
          x: area.x + x * area.width,
          y: area.y + y * area.height,
          width: w * area.width,
          height: h * area.height,
        });
        for (const scale of [2, 3]) {
          const { text } = await line(binarizeForOcr(img, img.height * scale));
          if (turnOf(text) === null) continue;
          dateText = text;
          break;
        }
      }
      return {
        kind: 'main',
        dateText,
        turn: turnOf(dateText),
        energy: read?.energy ?? null,
        raceDay: race,
        buttons: {
          rest: normal ? col.at(0.165, 0.4) : null,
          training: normal ? col.at(0.5, 0.4) : null,
          race: race ? col.at(0.5, 0.28) : col.at(0.844, 0.21),
          menu: col.at(0.951, 0.066),
          detail: col.at(0.896, race ? 0.617 : 0.706),
          outing: normal ? col.at(0.386, 0.21) : null,
        },
      };
    }
    // 값이 두 번 같아야 내므로 같은 화면을 거듭 보인다
    const menu = trainingMenuRecognizer();
    const spots = trainingSpotsRecognizer();
    let last: Extract<RecognitionEvent, { type: 'training-menu' }> | null = null;
    let buttons: Point[] = [];
    for (let i = 0; i < 6 && !(last && buttons.length === 5); i++) {
      const frame: AnalyzedFrame = { index: index++, at: index * 500, info, kindChanged: i === 0 };
      for (const e of [
        ...(await menu.recognize(frame, ctx)),
        ...(await spots.recognize(frame, ctx)),
      ]) {
        if (e.type === 'training-menu') last = e;
        if (e.type === 'training-spots' && e.screen === 'menu')
          buttons = e.spots.flatMap((s): Point[] =>
            s ? [[s.rect[0] + s.rect[2] / 2, s.rect[1] + s.rect[3] / 2]] : [],
          );
      }
    }
    if (!last || buttons.length !== 5) return { kind: 'unknown' };
    return {
      kind: 'menu',
      selected: ['speed', 'stamina', 'power', 'guts', 'wit'].indexOf(last.selected),
      gains: last.gains,
      failRate: last.failRate,
      partners: last.partners ?? null,
      extras: countExtras(px, info, last.partners?.length ?? 0),
      buttons,
      back: col.at(0.06, 0.068),
    };
  }

  return {
    async read(px, o = {}) {
      analyzer.reset({});
      const info = await analyzer.ingest(frameOf(px), options(px));
      try {
        if (info.kind === 'training-event') return await readEvent(px, info, o);
        if (info.kind === 'training-hud') return await readTraining(px, info);
        if (info.kind === 'training-start')
          return { kind: 'start', start: column(info).at(0.72, 0.138) };
        return { kind: 'unknown' };
      } finally {
        analyzer.release(info.id);
      }
    },
    async deck(px) {
      // 켤 때 한 번만 쓰므로 그때 읽어 들이고 버린다
      const { cv } = await resolveOpenCv(require('@techstark/opencv-js') as OpenCv);
      const matcher = createPooledOrbMatcher(cv);
      try {
        const orb = localAnalyzer(
          createFrameAnalyzer({ matcher, templates: async (k) => readTemplates(k) }),
        );
        const info = await orb.ingest(frameOf(px), options(px));
        if (info.kind !== 'training-start') return null;
        const frame: AnalyzedFrame = { index: 0, at: 0, info, kindChanged: true };
        const e = (
          await trainingStartRecognizer().recognize(frame, { ...ctx, analyzer: orb, ocr: null })
        ).find((x) => x.type === 'training-start');
        const slot = (c: { id: string; score: number }[] | undefined): SlotRead =>
          c?.[0] ? { id: c[0].id, sure: c[0].score >= SURE } : null;
        return { trainee: slot(e?.trainee), supports: [0, 1, 2, 3, 4, 5].map((i) => slot(e?.supports[i])) };
      } finally {
        matcher.dispose();
      }
    },
    async text(px, scale = 1, [from, to] = [0, 1]) {
      const y = Math.round(from * px.height);
      const img = crop(px, { x: 0, y, width: px.width, height: to * px.height - y });
      const [w, h] = [Math.round(img.width * scale), Math.round(img.height * scale)];
      const { lines } = await ocr.recognize(scale === 1 ? img : resizeRgba(img, w, h), { psm: 11 });
      return lines.map((l) => ({
        text: clean(l.text),
        at: [
          (l.bbox.x0 + l.bbox.x1) / 2 / w,
          (y + (l.bbox.y0 + l.bbox.y1) / 2 / scale) / px.height,
        ],
      }));
    },
    async conditions(px, tab, scale = 2) {
      const unit = Math.min(px.width, (px.height * 9) / 16);
      const mid = px.width / 2;
      const [tx, ty] = [tab[0] * px.width, tab[1] * px.height];
      const color = (x: number, y: number): Rgb => {
        const i = (Math.round(y) * px.width + Math.round(x)) * 4;
        return [px.data[i] ?? 0, px.data[i + 1] ?? 0, px.data[i + 2] ?? 0];
      };
      if (!isTabGreen(color(tx + LIST.tab * unit, ty))) return null;
      const [from, to] = [Math.round(ty + LIST.from * unit), Math.round(ty + LIST.to * unit)];
      const x = mid + LIST.probe * unit;
      // 이름과 설명 사이의 가는 줄은 이어 붙인다
      const cards: { y: number; end: number }[] = [];
      for (let y = from; y <= to; y++) {
        if (!isOrange(color(x, y))) continue;
        const last = cards.at(-1);
        if (last && y - last.end <= LIST.gap * unit) last.end = y;
        else cards.push({ y, end: y });
      }
      // 끝까지 차 있으면 아래에 더 있을 수 있다. 처음이 비지 않았는데 칸이 아니면 다른 창이다
      if (!isEmpty(color(x, to)) || !isEmpty(color(x, from))) return null;
      const names: string[] = [];
      for (const { y, end } of cards) {
        if (end - y < LIST.card * unit) return null;
        const [a, b] = LIST.name;
        const img = crop(px, { x: mid + LIST.left * unit, y: y + a * unit, width: LIST.width * unit, height: (b - a) * unit });
        const [w, h] = [Math.round(img.width * scale), Math.round(img.height * scale)];
        const { text } = await line(binarizeWhitish(resizeRgba(img, w, h)));
        if (!/[가-힣].*[가-힣]/.test(text)) return null;
        names.push(text);
      }
      return names;
    },
    dispose: () => ocr.dispose(),
  };
}
