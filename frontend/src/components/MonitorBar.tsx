import { useEffect, useState } from 'react'
import type { MonitorSample } from '../shared/types'
import {
  MONITOR_THRESHOLDS,
  formatMB,
  formatPct,
  formatRate,
  formatTime,
  severityLevel
} from '../lib/format'
import { errText } from '../lib/bastion'

interface Props {
  /** 有活动会话且不是 CLI 薄壳覆盖层时才轮询 */
  enabled: boolean
  /** 当前活动会话所属档案名；空 = 不轮询 */
  profileName: string | null
}

type MonState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ok'; sample: MonitorSample }
  | { kind: 'unsupported'; error?: string }
  | { kind: 'unavailable'; error?: string }

const POLL_MS = 2000

/**
 * 性能监控条：会话区上方的小条，每 2s 轮询 `/api/monitor?profile=`（shim: `monitorSample`）。
 *
 *  - 仅当有活动会话且档案存在时启用；切会话/切档案立刻换 profile 重新采样；离开会话（无活动会话 /
 *    CLI 覆盖层）停止轮询并清 timer；
 *  - 只对直连 Linux 档案有数据：`supported:false` 显示占位「仅直连 Linux」，不反复 toast；
 *  - 阈值配色与扩展一致：CPU 70 黄 / 85 红；内存 65 黄 / 70 红。
 */
export function MonitorBar({ enabled, profileName }: Props) {
  const [state, setState] = useState<MonState>({ kind: 'idle' })

  useEffect(() => {
    if (!enabled || !profileName) {
      setState({ kind: 'idle' })
      return
    }
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    setState({ kind: 'loading' })

    const tick = async (): Promise<void> => {
      try {
        const res = await window.bastion.monitorSample(profileName)
        if (cancelled) return
        if (res && res.ok !== false && res.supported !== false && res.sample) {
          setState({ kind: 'ok', sample: res.sample })
        } else if (res && res.supported === false) {
          setState({ kind: 'unsupported', error: res.error || '' })
        } else {
          setState({ kind: 'unavailable', error: (res && res.error) || '' })
        }
      } catch (err) {
        if (cancelled) return
        setState({ kind: 'unavailable', error: errText(err) })
      }
      if (!cancelled) timer = setTimeout(() => void tick(), POLL_MS)
    }

    void tick()
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [enabled, profileName])

  if (!enabled || !profileName) return null

  const sample = state.kind === 'ok' ? state.sample : null
  const cpu = sample?.cpuPct
  const memPct = sample?.memPct
  const cpuSev = severityLevel(cpu, MONITOR_THRESHOLDS.cpuWarn, MONITOR_THRESHOLDS.cpuError)
  const memSev = severityLevel(memPct, MONITOR_THRESHOLDS.memWarn, MONITOR_THRESHOLDS.memError)

  const tipLines: string[] = [`性能监控 · 档案 ${profileName}`]
  if (state.kind === 'ok') {
    tipLines.push(`采样时间：${formatTime(state.sample.at)}（每 ${POLL_MS / 1000}s 刷新）`)
    if (typeof state.sample.coreCount === 'number') tipLines.push(`CPU 核数：${state.sample.coreCount}`)
    if (Array.isArray(state.sample.load) && state.sample.load.length >= 3) {
      tipLines.push(`负载：${state.sample.load.slice(0, 3).map((x) => Number(x).toFixed(2)).join(' / ')}`)
    }
    if (state.sample.disk) {
      const d = state.sample.disk
      tipLines.push(
        `磁盘 ${d.mount ?? ''}：${typeof d.usedPct === 'number' ? `${d.usedPct.toFixed(0)}%` : '—'}` +
          (typeof d.usedMB === 'number' && typeof d.totalMB === 'number'
            ? `（${formatMB(d.usedMB)} / ${formatMB(d.totalMB)}）`
            : '')
      )
    }
    if (state.sample.netIface) tipLines.push(`网卡：${state.sample.netIface}（不含 lo）`)
    tipLines.push(`阈值：CPU ${MONITOR_THRESHOLDS.cpuWarn}% 黄 / ${MONITOR_THRESHOLDS.cpuError}% 红 · 内存 ${MONITOR_THRESHOLDS.memWarn}% 黄 / ${MONITOR_THRESHOLDS.memError}% 红`)
  } else if (state.kind === 'unsupported') {
    tipLines.push('仅直连 Linux 档案有性能数据（堡垒机 / 非 Linux / 采样失败不显示）')
    if (state.error) tipLines.push(`原因：${state.error}`)
  } else if (state.kind === 'unavailable') {
    tipLines.push('监控暂不可用（后端没返回数据；稍后会自动重试）')
    if (state.error) tipLines.push(`原因：${state.error}`)
  } else {
    tipLines.push('首次采样中（需要两次 /proc 快照，约 0.3 秒）…')
  }

  return (
    <div className="monitor-bar" title={tipLines.join('\n')}>
      <span className="monitor-label">📊 {profileName}</span>
      {state.kind === 'ok' && sample ? (
        <>
          <span className={`monitor-cell ${cpuSev}`}>CPU {formatPct(cpu, 1)}</span>
          <span className={`monitor-cell ${memSev}`}>
            内存 {formatPct(memPct, 1)}
            <span className="monitor-sub">
              （{formatMB(sample.memUsedMB)} / {formatMB(sample.memTotalMB)}）
            </span>
          </span>
          <span className="monitor-cell net">
            ↓ {formatRate(sample.netRxBps)}
            <span className="monitor-sub"> </span>↑ {formatRate(sample.netTxBps)}
          </span>
        </>
      ) : state.kind === 'unsupported' ? (
        <span className="monitor-cell muted">监控不可用（仅直连 Linux 档案）</span>
      ) : state.kind === 'unavailable' ? (
        <span className="monitor-cell muted">监控暂不可用</span>
      ) : (
        <span className="monitor-cell muted">监控采样中…</span>
      )}
    </div>
  )
}
