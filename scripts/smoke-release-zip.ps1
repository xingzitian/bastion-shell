#requires -Version 7.0
<#
.SYNOPSIS
  桌面发布包洁净环境冒烟（Windows / PowerShell 7）：解压 zip → 校验结构 → 跑包内 CLI → headless 起 exe。

.DESCRIPTION
  模拟普通用户拿到 zip 的实际路径，全程**临时目录 + 隔离环境**：
    - 解压到临时目录（不依赖仓库），检查顶层目录与必备文件；
    - 用临时 BASTIONSHELL_SHARED_DIR + 一条假档案跑包内 `bastion-cli/out/cli/main.js list`；
    - 用临时 APPDATA / 共享目录 / 端口 headless 起 exe，确认它**从包内 bastion-cli 找到 CLI 入口**、
      core 后端 18090 起来（/api/profiles 返回假档案）、Go 壳起来，然后清理；
    - 不读真实档案、不连任何机器、不写真实 `%APPDATA%\bastionshell` 与 `~/.bastionshell`。

  需要：Windows + PowerShell 7 + PATH 里有 node（≥22；CLI 用）。跑前要求 core 端口 18090 与 Go 端口空闲
  （被占用就直接报错，不会去杀别人的进程）。

  用法（在 shell_tools/bastion-wails 下）：
    pwsh scripts/smoke-release-zip.ps1
    pwsh scripts/smoke-release-zip.ps1 -ZipPath ..\dist\BastionShell-0.9.8-win-x64.zip -Keep
#>
param(
  [string]$ZipPath = '',
  [string]$WorkDir = '',
  [int]$GoPort = 18099,
  [int]$McpPort = 39399,
  [switch]$SkipHeadless,
  [switch]$Keep
)

$ErrorActionPreference = 'Stop'

# 脚本早期（try 之前：路径解析/zip 不存在/函数定义等）出错时也留下现场文件，CI 步骤据此打 annotation。
trap {
  $m = "$($_.Exception.Message)"
  Write-Host "`n=== 冒烟失败（脚本早期）：$m ==="
  try {
    if ($WorkDir) {
      New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null
      Set-Content -LiteralPath (Join-Path $WorkDir 'smoke-error.txt') -Value "smoke: $m" -Encoding utf8
    }
  } catch { }
  exit 1
}

$repo = Split-Path -Parent $PSScriptRoot
if (-not $ZipPath) {
  $m = Select-String -Path (Join-Path $repo 'version.go') -Pattern '^const version = "([^"]+)"'
  if (-not $m) { throw '没能从 version.go 解析 const version' }
  $ver = $m.Matches[0].Groups[1].Value
  $ZipPath = Join-Path $repo "..\dist\BastionShell-$ver-win-x64.zip"
}
if (-not (Test-Path $ZipPath)) { throw "找不到 zip：$ZipPath（先跑 scripts/build-desktop-dist-wsl.sh）" }
$ZipPath = (Resolve-Path $ZipPath).Path
$releaseName = [System.IO.Path]::GetFileNameWithoutExtension($ZipPath)
if (-not $WorkDir) { $WorkDir = Join-Path $env:TEMP 'bs-release-check' }
$root = Join-Path $WorkDir $releaseName

$proc = $null
$failed = $false
$saved = @{
  APPDATA = $env:APPDATA
  BASTIONSHELL_SHARED_DIR = $env:BASTIONSHELL_SHARED_DIR
  BASTIONSHELL_HEADLESS = $env:BASTIONSHELL_HEADLESS
  BASTIONSHELL_GO_PORT = $env:BASTIONSHELL_GO_PORT
  BASTIONSHELL_CLI_MCP_PORT = $env:BASTIONSHELL_CLI_MCP_PORT
  BASTIONSHELL_CLI_JS = $env:BASTIONSHELL_CLI_JS
}
function Restore-Env {
  foreach ($k in $saved.Keys) {
    if ($null -eq $saved[$k]) { Remove-Item "Env:$k" -ErrorAction SilentlyContinue }
    else { Set-Item "Env:$k" $saved[$k] }
  }
}

# 端口探测：不用 Get-NetTCPConnection（PS7 下依赖 NetTCPIP CIM 模块，云 runner/精简系统上可能不可用）；
# 直接 TCP 连一下 127.0.0.1，通 = 有人在听。清理检查也用它，行为一致且零依赖。
function Test-PortListening([int]$Port) {
  $c = $null
  try {
    $c = [System.Net.Sockets.TcpClient]::new()
    $ar = $c.BeginConnect('127.0.0.1', $Port, $null, $null)
    if ($ar.AsyncWaitHandle.WaitOne(400) -and $c.Connected) { return $true }
    return $false
  } catch {
    return $false
  } finally {
    if ($c) { try { $c.Close() } catch { } }
  }
}

# 解压 zip：不用 Expand-Archive（它只是 ZipFile 包装，但遇到异常时信息少、行为随 PS 版本漂移）；
# 直接 ZipFile.OpenRead + 逐条目 ExtractToFile —— 显式按 `/` 转 `\` 建目录，UTF-8 文件名（README-给使用者.md）稳。
function Expand-ZipTo([string]$Zip, [string]$Dest) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  if (Test-Path -LiteralPath $Dest) { Remove-Item -LiteralPath $Dest -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $Dest | Out-Null
  $arc = [System.IO.Compression.ZipFile]::OpenRead($Zip)
  try {
    foreach ($e in $arc.Entries) {
      $rel = ($e.FullName -replace '/', '\').TrimStart('\')
      if (-not $rel -or $rel.EndsWith('\')) { continue }
      $target = Join-Path $Dest $rel
      $parent = Split-Path -Parent $target
      if ($parent -and -not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
      [System.IO.Compression.ZipFileExtensions]::ExtractToFile($e, $target, $true)
    }
  } finally {
    $arc.Dispose()
  }
}

try {
  Write-Host "== 冒烟目标：$ZipPath（$([math]::Round((Get-Item $ZipPath).Length / 1MB, 2)) MB）"

  if (-not $SkipHeadless) {
    foreach ($p in 18090, $GoPort) {
      if (Test-PortListening $p) {
        throw "端口 $p 被占用（已有进程在监听 127.0.0.1:$p）；请先停掉占用进程，或用 -SkipHeadless 只做结构校验"
      }
    }
  }

  # ---- 1) 解压 + 结构校验 ----
  Expand-ZipTo -Zip $ZipPath -Dest $WorkDir

  $tops = @(Get-ChildItem $WorkDir | ForEach-Object { $_.Name })
  if ($tops.Count -ne 1 -or $tops[0] -ne $releaseName) {
    throw "zip 顶层目录不对：应为 $releaseName/，实际：$($tops -join ', ')"
  }
  $exePath = Join-Path $root 'BastionShell.exe'
  if (-not (Test-Path $exePath)) { throw "缺少 $exePath" }
  $exeSize = (Get-Item $exePath).Length
  if ($exeSize -lt 5MB) { throw "BastionShell.exe 只有 $([math]::Round($exeSize / 1MB, 1)) MB（< 5MB）" }
  foreach ($f in @(
      'BastionShell.exe', 'README-给使用者.md', 'CHANGELOG.md',
      'bastion-cli\out\cli\main.js', 'bastion-cli\package.json'
    )) {
    if (-not (Test-Path (Join-Path $root $f))) { throw "发布目录缺 $f" }
  }
  $cliMB = [math]::Round(((Get-ChildItem (Join-Path $root 'bastion-cli') -Recurse -File | Measure-Object Length -Sum).Sum / 1MB), 1)
  if ($cliMB -gt 40) { throw "bastion-cli 有 $cliMB MB（> 40MB），疑似把不该打包的东西带进去了" }
  Write-Host "✅ 解压结构正常：顶层 $releaseName/，exe $([math]::Round($exeSize / 1MB, 2)) MB，bastion-cli $cliMB MB"

  # 隔离的共享目录 / APPDATA；假档案只用于 list 与 /api/profiles 读取（不连接任何机器）
  $shared = Join-Path $WorkDir 'shared'
  $appdata = Join-Path $WorkDir 'appdata'
  New-Item -ItemType Directory -Force -Path $shared, $appdata | Out-Null
  '[{"name":"smoke","host":"127.0.0.1","port":22,"username":"smoke","authMethod":"password","mode":"direct"}]' |
    Set-Content -Path (Join-Path $shared 'profiles.jsonc') -Encoding utf8

  # ---- 2) 包内 CLI 自检 ----
  $env:BASTIONSHELL_SHARED_DIR = $shared
  $cliList = & node (Join-Path $root 'bastion-cli\out\cli\main.js') list 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0) { throw "包内 CLI list 失败（exit=$LASTEXITCODE）：$($cliList.Trim())" }
  if ($cliList -notmatch 'smoke') { throw "包内 CLI list 没读到假档案 smoke：$($cliList.Trim())" }
  Write-Host "✅ 包内 CLI list 正常：$($cliList.Trim())"

  if ($SkipHeadless) {
    Write-Host "== 跳过 headless exe 冒烟（-SkipHeadless）=="
  } else {
    # ---- 3) headless 起 exe：验证从包内 bastion-cli 拉起 core ----
    $env:APPDATA = $appdata
    $env:BASTIONSHELL_SHARED_DIR = $shared
    $env:BASTIONSHELL_HEADLESS = '1'
    $env:BASTIONSHELL_GO_PORT = "$GoPort"
    $env:BASTIONSHELL_CLI_MCP_PORT = "$McpPort"
    Remove-Item Env:BASTIONSHELL_CLI_JS -ErrorAction SilentlyContinue
    $outLog = Join-Path $WorkDir 'exe-stdout.log'
    $errLog = Join-Path $WorkDir 'exe-stderr.log'
    $proc = Start-Process -FilePath $exePath -WorkingDirectory $root -PassThru -WindowStyle Hidden `
      -RedirectStandardOutput $outLog -RedirectStandardError $errLog

    $profiles = $null
    for ($i = 0; $i -lt 80; $i++) {
      try {
        $profiles = Invoke-RestMethod -Uri 'http://127.0.0.1:18090/api/profiles' -TimeoutSec 2
        if ($null -ne $profiles) { break }
      } catch { }
      Start-Sleep -Milliseconds 500
    }
    if ($null -eq $profiles) { throw 'core 后端 18090 没有起来（20s 超时）' }
    $names = @($profiles | ForEach-Object { $_.name })
    if ($names -notcontains 'smoke') { throw "core /api/profiles 没返回假档案 smoke：$($names -join ',')" }
    Write-Host "✅ core /api/profiles 正常（来自隔离共享目录）：$($names -join ', ')"

    $ep = Invoke-RestMethod -Uri "http://127.0.0.1:$GoPort/api/shell/endpoint" -TimeoutSec 3
    Write-Host "✅ Go 壳 /api/shell/endpoint 正常：running=$($ep.running) pid=$($ep.pid)"

    $logPath = Join-Path $appdata 'bastionshell\bastionshell.log'
    if (-not (Test-Path $logPath)) { throw "exe 没有写日志：$logPath" }
    $logText = Get-Content $logPath -Raw
    $hit = [regex]::Match($logText, '找到 CLI 入口：[^\r\n]+')
    $expectCli = Join-Path $root 'bastion-cli\out\cli\main.js'
    if (-not $hit.Success) { throw "启动日志里没有「找到 CLI 入口」：$($logText.Trim())" }
    if ($hit.Value -notlike "*$expectCli") { throw "exe 没从包内 bastion-cli 找 CLI（实际：$($hit.Value)）" }
    if ($logText -notmatch '核心界面后端已启动') { throw '启动日志里没有「核心界面后端已启动」' }
    Write-Host "✅ exe 在洁净目录找到包内 CLI：$($hit.Value -replace '^找到 CLI 入口：', '')"

    $child = @(Get-CimInstance Win32_Process | Where-Object {
        $_.Name -eq 'node.exe' -and $_.CommandLine -like "*$WorkDir*"
      })
    if ($child.Count -lt 1) { throw '没看到包内 CLI 子进程（node）' }
    Write-Host "✅ 包内 CLI 子进程：$($child.Count) 个"
  }

  Write-Host "`n=== 洁净环境冒烟：通过 ==="
} catch {
  $failed = $true
  $msg = "$($_.Exception.Message)"
  Write-Host "`n=== 冒烟失败：$msg ==="
  # CI 排障：把失败原因 + 关键现场（exe 日志 / 解压后的顶层条目）写成 GitHub annotation，
  # 这样不用登录也能从 check-run 的 annotations 看到失败点（步骤日志要 auth）。
  # ⚠️ 每一步都单独 try：失败可能发生在 $appdata/$errLog 赋值之前（如解压/结构检查），
  #    不能让拼现场时再抛异常把 annotation 吞掉。
  try {
    $bits = @("smoke: $msg")
    try { if ($_.ScriptStackTrace) { $bits += "at " + (($_.ScriptStackTrace -split "`r?`n")[0]) } } catch { }
    try { if ($proc) { $bits += "exe exited=$($proc.HasExited) code=$($proc.ExitCode)" } } catch { }
    foreach ($f in @($errLog, $outLog)) {
      try {
        if ($f -and (Test-Path -LiteralPath $f)) {
          $t = Get-Content -LiteralPath $f -Raw -ErrorAction SilentlyContinue
          if ($t) { $bits += "[$([System.IO.Path]::GetFileName($f))] " + ($t.Trim() -replace "`r?`n", ' | ') }
        }
      } catch { }
    }
    try {
      if ($appdata) {
        $lp = Join-Path $appdata 'bastionshell\bastionshell.log'
        if (Test-Path -LiteralPath $lp) {
          $t = Get-Content -LiteralPath $lp -Raw -ErrorAction SilentlyContinue
          if ($t) { $bits += "[bastionshell.log tail] " + (($t.Trim() -split "`r?`n" | Select-Object -Last 8) -join ' | ') }
        }
      }
    } catch { }
    try {
      if ($WorkDir -and (Test-Path -LiteralPath $WorkDir)) {
        $bits += "[WorkDir] " + ((Get-ChildItem -LiteralPath $WorkDir | ForEach-Object { $_.Name }) -join ', ')
      }
    } catch { }
    $detail = (($bits -join ' ;; ') -replace '%', '%25' -replace "`r", '' -replace "`n", ' ')
    if ($detail.Length -gt 4000) { $detail = $detail.Substring(0, 4000) + '…' }
    try {
      if ($WorkDir) {
        New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null
        Set-Content -LiteralPath (Join-Path $WorkDir 'smoke-error.txt') -Value $detail -Encoding utf8
      }
    } catch { }
    Write-Host "::error title=smoke-release-zip::$detail"
  } catch { }
} finally {
  Restore-Env
  if ($proc -and -not $proc.HasExited) {
    & taskkill.exe /PID $proc.Id /T /F 2>$null | Out-Null
  }
  Get-CimInstance Win32_Process | Where-Object {
    # 只杀本冒烟起的 CLI（命令行里同时有 WorkDir 与 bastion-cli）；别误杀命令行里恰好带 -WorkDir 的其它 node（如调用方/CI runner）
    $_.Name -eq 'node.exe' -and $_.CommandLine -like "*$WorkDir*" -and $_.CommandLine -like "*bastion-cli*"
  } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 2
  $left = @()
  $ports = @()
  if (-not $SkipHeadless) {
    # ⚠️ 只数 node.exe / BastionShell.exe：脚本自己的命令行里也带 `-WorkDir <路径>`，
    #    按 CommandLine 匹配 *$WorkDir* 会把**自身 pwsh 进程**算成残留 → CI（传了 -WorkDir）永远误判失败！
    $left = @(Get-CimInstance Win32_Process | Where-Object {
        ($_.Name -eq 'node.exe' -and $_.CommandLine -like "*$WorkDir*" -and $_.CommandLine -like "*bastion-cli*") -or
        ($_.Name -eq 'BastionShell.exe' -and $_.CommandLine -like "*$WorkDir*")
      })
    $ports = @(@(18090, $GoPort) | Where-Object { Test-PortListening $_ })
    Write-Host "清理后：残留进程 $($left.Count) 个，残留监听端口 $($ports.Count) 个"
  }
  if ($left.Count -gt 0 -or $ports.Count -gt 0) {
    $failed = $true
    Write-Host "⚠️ 有残留，保留工作目录供排查：$WorkDir"
  } elseif (-not $Keep -and -not $failed -and (Test-Path $WorkDir)) {
    Remove-Item $WorkDir -Recurse -Force -ErrorAction SilentlyContinue
  } elseif (Test-Path $WorkDir) {
    Write-Host "工作目录保留在：$WorkDir"
  }
}
if ($failed) { exit 1 } else { exit 0 }
