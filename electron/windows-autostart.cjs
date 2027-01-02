// Windows 计划任务零延迟开机自启（当前用户登录触发，PT0S 无延迟）
// 支持两种权限模式：
// - 普通用户权限（RunLevel = 0）：直接通过 Schedule.Service 注册，无需 UAC 弹窗；
// - 管理员权限（RunLevel = 1）：首次写入时通过官方 Windows UAC 授权一次，之后每次开机 0 延迟无弹窗以最高权限启动，可突破 UIPI 捕获提权窗口按键。
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TASK_NAME = 'WEIKAV Local Driver AutoStart';
const PS_EXE = 'powershell.exe';
const PS_OPTS = { encoding: 'utf8', windowsHide: true, timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'] };

let cachedElevated = null;

function runPsEncoded(script, envExtra = {}, timeoutMs = 15000) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return execFileSync(
    PS_EXE,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { ...PS_OPTS, timeout: timeoutMs, env: { ...process.env, ...envExtra } },
  );
}

/** 检测当前进程是否以 Windows 管理员权限（High Integrity）运行 */
function isProcessElevated() {
  if (process.platform !== 'win32') return false;
  if (cachedElevated !== null) return cachedElevated;
  try {
    const out = runPsEncoded(
      '$p = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent()); if ($p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Write-Output "1" } else { Write-Output "0" }',
      {},
      6000,
    ).trim();
    cachedElevated = out.endsWith('1');
  } catch {
    cachedElevated = false;
  }
  return cachedElevated;
}

/**
 * 通过官方 UAC（Start-Process -Verb RunAs）以管理员权限执行一段临时 PowerShell 脚本
 * @returns {{ ok: boolean, cancelled?: boolean, error?: string }}
 */
function runElevatedPsScript(scriptContent) {
  if (process.platform !== 'win32') return { ok: false, error: 'unsupported' };
  const tmpFile = path.join(os.tmpdir(), `weikav-uac-${process.pid}-${Date.now()}.ps1`);
  try {
    fs.writeFileSync(tmpFile, `\ufeff${scriptContent}`, 'utf8');
    const launcher = `
$ErrorActionPreference = 'Stop'
try {
  $p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',$env:WEIKAV_TMP_PS1)
  if ($p.ExitCode -eq 0) { Write-Output 'ELEV_OK' } else { Write-Output ('ELEV_EXIT_' + $p.ExitCode) }
} catch {
  if ($_.Exception.Message -match 'canceled|取消|1223') { Write-Output 'ELEV_CANCEL' }
  else { Write-Output ('ELEV_ERR:' + $_.Exception.Message) }
}
`;
    const out = runPsEncoded(launcher, { WEIKAV_TMP_PS1: tmpFile }, 60000).trim();
    if (out.includes('ELEV_OK')) return { ok: true };
    if (out.includes('ELEV_CANCEL')) return { ok: false, cancelled: true, error: '已取消管理员授权' };
    return { ok: false, error: out || '管理员执行失败' };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  } finally {
    try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
  }
}

/**
 * 查询当前用户级开机计划任务状态
 * @returns {{ exists: boolean, enabled: boolean, elevated: boolean, path: string, args: string } | null}
 */
function queryWinStartupTask() {
  if (process.platform !== 'win32') return null;
  const script = `
$ErrorActionPreference = 'Stop'
try {
  $svc = New-Object -ComObject Schedule.Service
  $svc.Connect()
  $folder = $svc.GetFolder('\\')
  $task = $folder.GetTask($env:WEIKAV_TASK_NAME)
  $act = $null
  foreach ($a in $task.Definition.Actions) {
    if ($a.Type -eq 0) { $act = $a; break }
  }
  $out = @{
    exists = $true
    enabled = [bool]$task.Enabled
    elevated = ([int]$task.Definition.Principal.RunLevel -eq 1)
    path = if ($act) { [string]$act.Path } else { '' }
    args = if ($act) { [string]$act.Arguments } else { '' }
  }
  Write-Output ($out | ConvertTo-Json -Compress)
} catch {
  Write-Output '{"exists":false,"enabled":false,"elevated":false,"path":"","args":""}'
}
`;
  try {
    const raw = runPsEncoded(script, { WEIKAV_TASK_NAME: TASK_NAME }).trim();
    const lines = raw.split(/\r?\n/).filter(Boolean);
    const jsonStr = lines[lines.length - 1] || '';
    const parsed = JSON.parse(jsonStr);
    return {
      exists: !!parsed.exists,
      enabled: !!parsed.enabled,
      elevated: !!parsed.elevated,
      path: String(parsed.path || ''),
      args: String(parsed.args || ''),
    };
  } catch {
    return null;
  }
}

function buildRegisterScript({ taskName, exePath, argStr, elevated, userId }) {
  const esc = (s) => String(s).replace(/'/g, "''");
  const runLevel = elevated ? 1 : 0;
  const desc = elevated
    ? 'WEIKAV Local Driver instant logon startup (0s delay, highest privileges)'
    : 'WEIKAV Local Driver instant logon startup (0s delay, standard user)';
  return `
$ErrorActionPreference = 'Stop'
$svc = New-Object -ComObject Schedule.Service
$svc.Connect()
$folder = $svc.GetFolder('\\')
$td = $svc.NewTask(0)
$userId = '${esc(userId)}'
$td.RegistrationInfo.Description = '${esc(desc)}'
$td.Principal.UserId = $userId
$td.Principal.LogonType = 3
$td.Principal.RunLevel = ${runLevel}

$settings = $td.Settings
$settings.Enabled = $true
$settings.DisallowStartIfOnBatteries = $false
$settings.StopIfGoingOnBatteries = $false
$settings.ExecutionTimeLimit = 'PT0S'
$settings.MultipleInstances = 2
$settings.StartWhenAvailable = $true
$settings.AllowDemandStart = $true
$settings.Priority = 5

$trig = $td.Triggers.Create(9)
$trig.UserId = $userId
$trig.Delay = 'PT0S'
$trig.Enabled = $true

$act = $td.Actions.Create(0)
$act.Path = '${esc(exePath)}'
$act.Arguments = '${esc(argStr)}'
$act.WorkingDirectory = Split-Path -Parent '${esc(exePath)}'

$folder.RegisterTaskDefinition('${esc(taskName)}', $td, 6, $null, $null, 3) | Out-Null
Write-Output 'OK'
`;
}

function currentUserId() {
  const domain = process.env.USERDOMAIN || '';
  const user = process.env.USERNAME || os.userInfo().username || '';
  return domain ? `${domain}\\${user}` : user;
}

/**
 * 创建 / 更新当前用户级登录即触发计划任务
 * @param {{ exePath: string, args: string[], elevated?: boolean, allowUac?: boolean }} opts
 * @returns {{ ok: boolean, cancelled?: boolean, error?: string }}
 */
function registerWinStartupTask({ exePath, args = [], elevated = false, allowUac = true }) {
  if (process.platform !== 'win32' || !exePath) return { ok: false, error: 'unsupported' };
  const argStr = args.map((a) => (/\s/.test(String(a)) ? `"${String(a).replace(/"/g, '\\"')}"` : String(a))).join(' ');
  const script = buildRegisterScript({
    taskName: TASK_NAME,
    exePath: String(exePath),
    argStr,
    elevated: !!elevated,
    userId: currentUserId(),
  });

  const existing = queryWinStartupTask();
  const needsAdmin = !!elevated || !!existing?.elevated;

  if (!needsAdmin || isProcessElevated()) {
    try {
      const out = runPsEncoded(script);
      if (out.includes('OK')) return { ok: true };
    } catch (err) {
      if (!allowUac) return { ok: false, error: err?.message || String(err) };
    }
  }

  if (!allowUac) return { ok: false, error: '需要管理员权限更新计划任务' };
  return runElevatedPsScript(script);
}

/** 删除计划任务（若原任务为最高权限且当前非管理员，则请求一次 UAC 删除） */
function removeWinStartupTask({ allowUac = true } = {}) {
  if (process.platform !== 'win32') return { ok: true };
  const esc = (s) => String(s).replace(/'/g, "''");
  const script = `
$ErrorActionPreference = 'Stop'
$svc = New-Object -ComObject Schedule.Service
$svc.Connect()
$folder = $svc.GetFolder('\\')
try {
  $folder.DeleteTask('${esc(TASK_NAME)}', 0)
} catch {
  if ($_.Exception.Message -notmatch '0x80070002|cannot find|找不到') { throw }
}
Write-Output 'OK'
`;
  const existing = queryWinStartupTask();
  if (!existing || !existing.exists) return { ok: true };
  if (!existing.elevated || isProcessElevated()) {
    try {
      runPsEncoded(script);
      return { ok: true };
    } catch (err) {
      if (!allowUac) return { ok: false, error: err?.message || String(err) };
    }
  }
  if (!allowUac) return { ok: false, error: '需要管理员权限删除最高权限计划任务' };
  return runElevatedPsScript(script);
}

/** 以管理员权限重启当前程序（弹一次官方 UAC 窗口） */
function launchElevatedExe(exePath, args = []) {
  if (process.platform !== 'win32' || !exePath) return { ok: false, error: 'unsupported' };
  const esc = (s) => String(s).replace(/'/g, "''");
  const argArr = args.length
    ? `-ArgumentList @(${args.map((a) => `'${esc(a)}'`).join(',')})`
    : '';
  const script = `
$ErrorActionPreference = 'Stop'
try {
  Start-Process -FilePath '${esc(exePath)}' ${argArr} -Verb RunAs
  Write-Output 'LAUNCH_OK'
} catch {
  if ($_.Exception.Message -match 'canceled|取消|1223') { Write-Output 'LAUNCH_CANCEL' }
  else { Write-Output ('LAUNCH_ERR:' + $_.Exception.Message) }
}
`;
  try {
    const out = runPsEncoded(script, {}, 60000).trim();
    if (out.includes('LAUNCH_OK')) return { ok: true };
    if (out.includes('LAUNCH_CANCEL')) return { ok: false, cancelled: true, error: '已取消管理员授权' };
    return { ok: false, error: out || '提权启动失败' };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

module.exports = {
  TASK_NAME,
  isProcessElevated,
  queryWinStartupTask,
  registerWinStartupTask,
  removeWinStartupTask,
  launchElevatedExe,
};
