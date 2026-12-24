/**
 * 展示格式化（纯函数，无 DOM 依赖，可直接被 node 测试）：
 * 大小/速率/百分比/时间/耗时 + 性能监控阈值分级（CPU 70/85 黄/红；内存 65/70 黄/红，与扩展一致）。
 */

/** 性能监控阈值（与扩展 `core/sysMonitor` 的默认值一致：CPU 70/85，内存 65/70） */
export const MONITOR_THRESHOLDS = {
  cpuWarn: 70,
  cpuError: 85,
  memWarn: 65,
  memError: 70
} as const

export type Severity = 'ok' | 'warn' | 'error'

/** 按阈值分级：`pct >= error` 红，`pct >= warn` 黄，其余正常；非有限值 → 'ok' */
export function severityLevel(pct: number | undefined | null, warnAt: number, errorAt: number): Severity {
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return 'ok'
  if (pct >= errorAt) return 'error'
  if (pct >= warnAt) return 'warn'
  return 'ok'
}

export function formatBytes(bytes: number | undefined | null, digits = 1): string {
  const n = Number(bytes)
  if (!Number.isFinite(n) || n < 0) return '—'
  if (n < 1024) return `${Math.round(n)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = n / 1024
  let u = 0
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024
    u++
  }
  return `${v.toFixed(digits)} ${units[u]}`
}

/** MB → 可读大小（`memUsedMB` / `memTotalMB`，>=1024MB 显示 GB） */
export function formatMB(mb: number | undefined | null, digits = 1): string {
  const n = Number(mb)
  if (!Number.isFinite(n) || n < 0) return '—'
  if (n >= 1024) return `${(n / 1024).toFixed(digits)} GB`
  return `${n.toFixed(n >= 100 ? 0 : digits)} MB`
}

/** 网络速率（bytes/s → B/s / KB/s / MB/s） */
export function formatRate(bytesPerSec: number | undefined | null, digits = 1): string {
  const n = Number(bytesPerSec)
  if (!Number.isFinite(n) || n < 0) return '—'
  return `${formatBytes(n, digits)}/s`
}

/** 百分比（0–100 → "12.3%"）；缺省显示 "…"（首次采样还没出值） */
export function formatPct(pct: number | undefined | null, digits = 1, fallback = '…'): string {
  const n = Number(pct)
  if (pct === undefined || pct === null || !Number.isFinite(n)) return fallback
  return `${n.toFixed(digits)}%`
}

/** 毫秒时间戳（或 ISO 字符串）→ 本地时间 `YYYY-MM-DD HH:mm:ss` 风格 */
export function formatTime(at: number | string | undefined | null): string {
  if (at === undefined || at === null || at === '') return '—'
  let d: Date
  if (typeof at === 'number') d = new Date(at)
  else {
    const n = Number(at)
    d = Number.isFinite(n) && String(at).trim() !== '' ? new Date(n) : new Date(String(at))
  }
  if (Number.isNaN(d.getTime())) return String(at)
  const p = (x: number): string => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** 耗时（ms）：`0.8s` / `12.3s` / `2m 03s` / `1h 02m` */
export function formatDuration(ms: number | undefined | null): string {
  const n = Number(ms)
  if (!Number.isFinite(n) || n < 0) return '—'
  if (n < 1000) return `${Math.round(n)}ms`
  const sec = n / 1000
  if (sec < 60) return `${sec.toFixed(1)}s`
  const totalSec = Math.round(sec)
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  if (m < 60) return `${m}m ${String(s).padStart(2, '0')}s`
  const h = Math.floor(m / 60)
  return `${h}h ${String(m % 60).padStart(2, '0')}m`
}

/** 运行中展示的已用时间（`mm:ss` 或 `h:mm:ss`），小于 1 小时用 `ss.s 秒`？这里统一 `mm:ss` */
export function formatElapsed(ms: number | undefined | null): string {
  const n = Number(ms)
  if (!Number.isFinite(n) || n < 0) return '0:00'
  const total = Math.floor(n / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${m}:${String(s).padStart(2, '0')}`
}

/** 把 `at`（毫秒数或 ISO 字符串）转成毫秒；解析不了返回 NaN */
export function toMillis(at: number | string | undefined | null): number {
  if (typeof at === 'number') return Number.isFinite(at) ? at : NaN
  if (typeof at === 'string' && at.trim()) {
    const n = Number(at)
    if (Number.isFinite(n)) return n
    const t = Date.parse(at)
    return Number.isFinite(t) ? t : NaN
  }
  return NaN
}

/** 传输方向文案 */
export function directionLabel(direction: string | undefined): string {
  return direction === 'receive' ? '下载' : '上传'
}

/** 传输方法文案（sftp / rz / sz；旧记录没 method = zmodem） */
export function transferMethodLabel(method: string | undefined): string {
  if (method === 'sftp') return 'SFTP'
  if (method === 'rz') return 'rz（ZMODEM 上传）'
  if (method === 'sz') return 'sz（ZMODEM 下载）'
  return 'ZMODEM'
}
