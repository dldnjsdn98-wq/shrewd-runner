/** 기기: 화면을 찍고 누른다. PC판은 이 인터페이스만 새로 만들면 된다 */
import { execFile } from 'node:child_process';
import sharp from 'sharp';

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

export async function decode(image: Buffer): Promise<Pixels & { full: readonly [number, number] }> {
  const meta = await sharp(image).metadata();
  const [w, h] = [meta.width, meta.height];
  const k = Math.min(1, SHORT_SIDE / Math.min(w, h));
  const { data, info } = await sharp(image)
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
  let size: readonly [number, number] | null = null;
  return {
    async capture() {
      const { full, ...pixels } = await decode(await adb('exec-out', 'screencap', '-p'));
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
