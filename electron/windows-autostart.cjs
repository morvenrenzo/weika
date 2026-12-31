// Windows 计划任务零延迟开机自启（当前用户登录触发，PT0S 无延迟、普通用户权限无 UAC 弹窗）
// 相比 HKCU\...\Run 可跳过 Windows 10/11 的 1 分钟启动节流延迟，开机进桌面 1–2 秒即开始统计。
const { execFileSync } = require('node:child_process');

const TASK_NAME = 'WEIKAV Local Driver AutoStart';
const PS_EXE = 'powershell.exe';
const PS_OPTS = { encoding: 'utf8', windowsHide: true, timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] };

function runPsEncoded(script, envExtra = {}) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return execFileSync(
    PS_EXE,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { ...PS_OPTS, env: { ...process.env, ...envExtra } },
  );
}

/**
 * 查询当前用户级开机计划任务状态
 * @returns {{ exists: boolean, enabled: boolean, path: string, args: string } | null}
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
    path = if ($act) { [string]$act.Path } else { '' }
    args = if ($act) { [string]$act.Arguments } else { '' }
  }
  Write-Output ($out | ConvertTo-Json -Compress)
} catch {
  Write-Output '{"exists":false,"enabled":false,"path":"","args":""}'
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
      path: String(parsed.path || ''),
      args: String(parsed.args || ''),
    };
  } catch {
    return null;
  }
}

/**
 * 创建 / 更新当前用户级登录即触发计划任务（0 延迟、永不超时、电池供电也运行、无 UAC 弹窗）
 * @param {{ exePath: string, args: string[] }} opts
 * @returns {boolean}
 */
function registerWinStartupTask({ exePath, args = [] }) {
  if (process.platform !== 'win32' || !exePath) return false;
  const argStr = args.map((a) => (/\s/.test(String(a)) ? `"${String(a).replace(/"/g, '\\"')}"` : String(a))).join(' ');
  const script = `
$ErrorActionPreference = 'Stop'
$svc = New-Object -ComObject Schedule.Service
$svc.Connect()
$folder = $svc.GetFolder('\\')
$td = $svc.NewTask(0)
$userId = "$env:USERDOMAIN\\$env:USERNAME"
$td.RegistrationInfo.Description = 'WEIKAV Local Driver instant logon startup (0s delay, standard user)'
$td.Principal.UserId = $userId
$td.Principal.LogonType = 3
$td.Principal.RunLevel = 0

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
$act.Path = $env:WEIKAV_TASK_EXE
$act.Arguments = $env:WEIKAV_TASK_ARGS
$act.WorkingDirectory = Split-Path -Parent $env:WEIKAV_TASK_EXE

$folder.RegisterTaskDefinition($env:WEIKAV_TASK_NAME, $td, 6, $null, $null, 3) | Out-Null
Write-Output 'OK'
`;
  try {
    const out = runPsEncoded(script, {
      WEIKAV_TASK_NAME: TASK_NAME,
      WEIKAV_TASK_EXE: String(exePath),
      WEIKAV_TASK_ARGS: argStr,
    });
    return out.includes('OK');
  } catch (err) {
    console.warn('[autostart] 注册计划任务失败，将回退注册表模式：', err?.message || err);
    return false;
  }
}

/** 删除计划任务（若不存在则静默成功） */
function removeWinStartupTask() {
  if (process.platform !== 'win32') return true;
  const script = `
try {
  $svc = New-Object -ComObject Schedule.Service
  $svc.Connect()
  $folder = $svc.GetFolder('\\')
  $folder.DeleteTask($env:WEIKAV_TASK_NAME, 0)
} catch { }
Write-Output 'OK'
`;
  try {
    runPsEncoded(script, { WEIKAV_TASK_NAME: TASK_NAME });
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  TASK_NAME,
  queryWinStartupTask,
  registerWinStartupTask,
  removeWinStartupTask,
};
