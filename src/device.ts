/** 기기: 화면을 찍고 누른다. PC판은 이 인터페이스만 새로 만들면 된다 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import sharp, { type Raw } from 'sharp';

export interface Pixels {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}
/** 화면 비율 자리(0~1) */
export type Point = readonly [x: number, y: number];

export interface Device {
  capture(): Promise<Pixels>;
  tap(at: Point): Promise<void>;
  /** 열린 창을 닫는다(뒤로 가기) */
  back(): Promise<void>;
  /** 기기에 알림을 띄운다 */
  notify(title: string, body: string): Promise<void>;
}

/** 인식기가 보정된 크기: 짧은 변 720 */
const SHORT_SIDE = 720;

type Shot = Pixels & { full: readonly [number, number] };
export async function decode(image: Buffer): Promise<Shot> {
  const meta = await sharp(image).metadata();
  return shrink(image, meta.width, meta.height);
}
async function shrink(image: Buffer, w: number, h: number, raw?: Raw): Promise<Shot> {
  const k = Math.min(1, SHORT_SIDE / Math.min(w, h));
  const { data, info } = await sharp(image, raw && { raw })
    .resize(Math.round(w * k), Math.round(h * k), { fit: 'fill' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    width: info.width,
    height: info.height,
    data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length),
    full: [w, h],
  };
}

const unzip = promisify(gunzip);
const RGBA = 1;
/** 기기가 압축해 보낸 원본(폭, 높이, 형식, ... 뒤에 픽셀). 모르는 모양이면 null */
async function decodeRaw(zipped: Buffer): Promise<Shot | null> {
  const all = await unzip(zipped).catch(() => null);
  if (!all || all.length < 16) return null;
  const [w, h] = [all.readUInt32LE(0), all.readUInt32LE(4)];
  // 머리는 안드로이드 버전에 따라 12나 16바이트다
  const head = all.length - w * h * 4;
  if (!w || !h || all.readUInt32LE(8) !== RGBA || (head !== 12 && head !== 16)) return null;
  return shrink(all.subarray(head), w, h, { width: w, height: h, channels: 4 });
}

/** 원본이 이만큼 이상하게 오면 이 기기에서는 PNG로만 찍는다 */
const RAW_MISSES = 3;
/** 화면 찍기. 기기에서 PNG로 만드는 것보다 원본을 약하게 압축해 받는 것이 두 배쯤 빠르고 그림은 같다(태블릿 실측 1.26초 → 0.65초) */
export function screenshot(adb: (...args: string[]) => Promise<Buffer>): () => Promise<Shot> {
  let misses = 0;
  return async () => {
    if (misses < RAW_MISSES) {
      const shot = await decodeRaw(await adb('exec-out', 'screencap | gzip -1'));
      if (shot) {
        misses = 0;
        return shot;
      }
      misses++;
    }
    return decode(await adb('exec-out', 'screencap', '-p'));
  };
}

const run = (file: string, args: readonly string[]) =>
  new Promise<Buffer>((resolve, reject) => {
    execFile(
      file,
      [...args],
      { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: 20_000 },
      (err, out, stderr) =>
        err
          ? reject(new Error(`adb: ${stderr.toString().trim() || err.message}`))
          : resolve(out),
    );
  });

/** 기기의 셸이 다시 해석하므로 작은따옴표로 감싼다 */
export const shellQuote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

export function adbDevice(o: { adb: string; serial: string | null }): Device {
  const adb = (...args: string[]) => run(o.adb, [...(o.serial ? ['-s', o.serial] : []), ...args]);
  const take = screenshot(adb);
  let size: readonly [number, number] | null = null;
  return {
    async capture() {
      const { full, ...pixels } = await take();
      size = full;
      return pixels;
    },
    async tap([x, y]) {
      if (!size) throw new Error('화면을 찍기 전에는 누를 수 없어요');
      const at = [x * size[0], y * size[1]].map((v) => String(Math.round(v)));
      await adb('shell', 'input', 'tap', ...at);
    },
    async back() {
      await adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
    },
    async notify(title, body) {
      // 안드로이드 10부터. 없는 기기에서는 PC 알림만 쓴다
      await adb(
        'shell',
        `cmd notification post -t ${shellQuote(title)} shrewd ${shellQuote(body)}`,
      ).catch(() => undefined);
    },
  };
}
