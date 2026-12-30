/** PC 알림. 안 되면 조용히 넘어간다: 터미널과 기기 알림이 따로 있다 */
import { execFile } from 'node:child_process';

const quiet = (file: string, args: string[], env: Record<string, string> = {}) =>
  execFile(file, args, { env: { ...process.env, ...env }, timeout: 20_000 }, () => undefined);

export async function notifyPc(title: string, body: string, url: string | null): Promise<void> {
  process.stdout.write('\x07');
  // 글은 환경 변수로 넘긴다: 명령으로 해석되지 않게
  const env = { SHREWD_TITLE: title, SHREWD_BODY: body };
  if (process.platform === 'win32')
    quiet(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        'Add-Type -AssemblyName System.Windows.Forms; $n = New-Object System.Windows.Forms.NotifyIcon; $n.Icon = [System.Drawing.SystemIcons]::Information; $n.Visible = $true; $n.ShowBalloonTip(10000, $env:SHREWD_TITLE, $env:SHREWD_BODY, "Info"); Start-Sleep 10; $n.Dispose()',
      ],
      env,
    );
  else if (process.platform === 'darwin')
    quiet(
      'osascript',
      [
        '-e',
        'display notification (system attribute "SHREWD_BODY") with title (system attribute "SHREWD_TITLE") sound name "Glass"',
      ],
      env,
    );
  else quiet('notify-send', [title, body]);
  if (url)
    await fetch(url, {
      method: 'POST',
      body: `${title}\n${body}`,
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined);
}
