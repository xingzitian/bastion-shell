import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DeployDangerousHit, DeployFinishedInfo, DeployRunningInfo } from '../shared/types'
import { callBastion, errText } from '../lib/bastion'
import { describeDangerousHit, trackDeployRun } from '../lib/deployRun'
import { formatTime, toMillis } from '../lib/format'
import { parseDeployReportMessage, prepareReportSrcDoc } from '../lib/reportHtml'
import { ConfirmDialog } from './ConfirmDialog'

interface Props {
  onClose: () => void
  onToast: (kind: 'info' | 'error' | 'success', text: string) => void
  /** 报告刷新 / 重跑结束 → App 可通知部署页刷新列表（可选） */
  onReportUpdated?: () => void
}

interface ReportState {
  html: string
  name: string
  okCount: number
  total: number
  at?: number | string
  unit?: string
  /** 每次刷新递增：作为 iframe key 强制重载 srcDoc */
  key: number
}

/**
 * 部署报告面板（大弹窗 + iframe srcDoc）：
 *   - `deployLatestReport()` 取最近报告（无报告 → 「还没有报告」，不报错 toast）；
 *   - iframe 用 `sandbox="allow-scripts"` 渲染 Lead/T3 的 desktop 模式 HTML；
 *   - 监听 `window.message`：仅处理 `source === 'bastion-deploy-report'` + `type === 'rerunHost'`；
 *     先确认主机 → `deployRerun(host)`；返回 `needConfirm` → 列出阶段/命令/命中原因再确认 →
 *     `deployRerun(host, true)`；随后轮询 `deployStatus()`，结束刷新报告（iframe 重载）；
 *   - 404 / 无报告 → 空态提示 + 重新读取；网络/读取错误 → 错误框 + 重试；
 *   - 关闭时停掉轮询（后端重跑继续，重开报告/部署页可继续看进度）。
 */
export function DeployReportDialog({ onClose, onToast, onReportUpdated }: Props) {
  const [report, setReport] = useState<ReportState | null>(null)
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [notFoundNote, setNotFoundNote] = useState('')
  const [loadError, setLoadError] = useState<string | null>(null)

  const [rerunAsk, setRerunAsk] = useState<{ host: string } | null>(null)
  const [dangerous, setDangerous] = useState<{ host: string; hits: DeployDangerousHit[] } | null>(null)
  const [rerunBusy, setRerunBusy] = useState(false)
  const [rerunTracking, setRerunTracking] = useState(false)
  const [rerunRunning, setRerunRunning] = useState<DeployRunningInfo | null>(null)
  const [rerunError, setRerunError] = useState<{ title: string; lines: string[] } | null>(null)

  const frameRef = useRef<HTMLIFrameElement>(null)
  const mountedRef = useRef(true)
  const rerunCancelRef = useRef<(() => void) | null>(null)

  const fetchReport = useCallback(async (silent = false): Promise<boolean> => {
    if (!silent) setLoading(true)
    setLoadError(null)
    try {
      const res = await callBastion('deployLatestReport', (api) => api.deployLatestReport())
      if (!mountedRef.current) return false
      if (!res || res.ok === false || typeof res.html !== 'string') {
        setReport(null)
        setNotFound(true)
        setNotFoundNote((res && res.error) || '')
        return false
      }
      setReport({
        html: res.html,
        name: res.name ?? res.view?.name ?? '部署报告',
        okCount: res.okCount ?? res.view?.okCount ?? 0,
        total: res.total ?? res.view?.total ?? 0,
        at: res.at ?? res.view?.at,
        unit: res.unit,
        key: Date.now() + Math.random()
      })
      setNotFound(false)
      setNotFoundNote('')
      return true
    } catch (e) {
      if (mountedRef.current) {
        setLoadError(errText(e))
        setReport(null)
        setNotFound(false)
      }
      return false
    } finally {
      if (mountedRef.current && !silent) setLoading(false)
    }
  }, [])

  const stopRerunTracking = useCallback((): void => {
    if (rerunCancelRef.current) {
      try {
        rerunCancelRef.current()
      } catch {
        /* ignore */
      }
      rerunCancelRef.current = null
    }
  }, [])

  const handleRerunFinished = useCallback(
    async (host: string, fin: DeployFinishedInfo | null): Promise<void> => {
      rerunCancelRef.current = null
      if (mountedRef.current) {
        setRerunTracking(false)
        setRerunRunning(null)
      }
      await fetchReport(true)
      onReportUpdated?.()
      if (!mountedRef.current) return
      if (!fin) {
        onToast('info', '重跑已结束，报告已刷新')
        return
      }
      const okCount = Number.isFinite(Number(fin.okCount)) ? Number(fin.okCount) : 0
      const total = Number.isFinite(Number(fin.total)) ? Number(fin.total) : 0
      if (fin.stopped) {
        onToast('info', `重跑 ${host} 已停止：成功 ${okCount}/${total}（报告已刷新）`)
      } else if (fin.error || okCount < total) {
        onToast('error', `重跑 ${host} 失败：成功 ${okCount}/${total}（报告已刷新）`)
      } else {
        onToast('success', `重跑 ${host} 完成：成功 ${okCount}/${total}（报告已刷新）`)
      }
    },
    [fetchReport, onReportUpdated, onToast]
  )

  const startRerunTracking = useCallback(
    (host: string, startedAt?: number): void => {
      stopRerunTracking()
      setRerunTracking(true)
      setRerunRunning(null)
      rerunCancelRef.current = trackDeployRun({
        startedAt: startedAt ?? Date.now(),
        onRunning: (r) => {
          if (mountedRef.current) setRerunRunning(r)
        },
        onFinished: (fin) => handleRerunFinished(host, fin)
      })
    },
    [handleRerunFinished, stopRerunTracking]
  )

  // 挂载：读最近报告；卸载：停轮询
  useEffect(() => {
    mountedRef.current = true
    void fetchReport()
    return () => {
      mountedRef.current = false
      stopRerunTracking()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 监听报告 iframe 的 postMessage（只认 source/type 协议；只接受本 iframe 发来的）
  useEffect(() => {
    const onMessage = (ev: MessageEvent): void => {
      const msg = parseDeployReportMessage(ev.data)
      if (!msg) return
      // 合成/测试事件没有 source；真实事件要求来自当前 iframe
      if (ev.source && frameRef.current?.contentWindow && ev.source !== frameRef.current.contentWindow) return
      setRerunAsk({ host: msg.host })
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  const runRerun = async (host: string, confirm?: boolean): Promise<void> => {
    if (rerunBusy) return
    setRerunBusy(true)
    setRerunError(null)
    try {
      const res = confirm
        ? await callBastion('deployRerun', (api) => api.deployRerun(host, true))
        : await callBastion('deployRerun', (api) => api.deployRerun(host))
      if (!mountedRef.current) return
      if (res && res.needConfirm) {
        // 高危命令：先收起「确认重跑主机」，改为列出命中原因再确认
        setRerunAsk(null)
        setDangerous({ host, hits: Array.isArray(res.dangerous) ? res.dangerous : [] })
        return
      }
      if (res && res.ok && res.started) {
        setRerunAsk(null)
        setDangerous(null)
        onToast('info', `已开始重跑主机 ${host}（按上次报告的任务）`)
        startRerunTracking(host)
        return
      }
      const lines =
        res && Array.isArray(res.errors) && res.errors.length > 0
          ? res.errors
          : res && res.error
            ? [res.error]
            : ['未知错误（后端未返回原因）']
      setRerunAsk(null)
      setDangerous(null)
      setRerunError({ title: `重跑 ${host} 失败`, lines })
      onToast('error', `重跑 ${host} 失败：${lines[0]}`)
    } catch (e) {
      if (mountedRef.current) {
        const msg = errText(e)
        setRerunAsk(null)
        setDangerous(null)
        setRerunError({ title: `重跑 ${host} 失败`, lines: [msg] })
        onToast('error', `重跑 ${host} 失败：${msg}`)
      }
    } finally {
      if (mountedRef.current) setRerunBusy(false)
    }
  }

  const srcDoc = useMemo(() => (report ? prepareReportSrcDoc(report.html) : ''), [report])

  const rerunStageText = rerunRunning
    ? `阶段 ${rerunRunning.stageNo ?? '?'}/${rerunRunning.stageCount ?? '?'}${rerunRunning.stageName ? `「${rerunRunning.stageName}」` : ''} · 当前主机 ${rerunRunning.currentHost || '—'} · 进度 ${rerunRunning.done ?? 0}/${rerunRunning.total ?? 0}`
    : ''

  return (
    <>
      <div className="modal-backdrop report-backdrop" onClick={onClose}>
        <div
          className="modal report-modal"
          onClick={(e) => e.stopPropagation()}
          role="dialog"
          aria-modal="true"
          aria-label="部署报告"
        >
          <div className="deploy-editor-head">
            <h2>📄 部署报告{report ? `：${report.name}` : ''}</h2>
            {report && (
              <span className="muted">
                {formatTime(report.at)} · 成功 {report.okCount}/{report.total}
                {report.unit ? ` ${report.unit}` : ''}
              </span>
            )}
            <span style={{ flex: 1 }} />
            {rerunTracking && <span className="dp-badge running">⟳ 重跑中</span>}
            <button
              type="button"
              className="mini-btn"
              onClick={() => void fetchReport()}
              disabled={loading || rerunTracking}
              title="重新读取最近报告（刷新 iframe）"
            >
              {loading ? '读取中…' : '⟳ 刷新报告'}
            </button>
            <button
              type="button"
              className="icon-btn"
              title="关闭报告（正在进行的重跑不会被中断）"
              onClick={onClose}
            >
              ✕
            </button>
          </div>

          {rerunTracking && (
            <div className="report-rerun-strip">
              <span>⟳ 正在重跑：{rerunStageText || '等待后端状态…'}</span>
              <span style={{ flex: 1 }} />
              <span className="muted">结束后会自动刷新报告</span>
            </div>
          )}

          {rerunError && (
            <div className="deploy-err-box dp-error-box">
              <div className="dp-error-head">
                <span className="deploy-err-title">✗ {rerunError.title}</span>
                <span style={{ flex: 1 }} />
                <button type="button" className="icon-btn" title="收起" onClick={() => setRerunError(null)}>
                  ✕
                </button>
              </div>
              <ul className="deploy-issue-list">
                {rerunError.lines.map((l, i) => (
                  <li key={i}>{l}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="report-body">
            {loading && !report && !notFound && !loadError && <div className="muted report-loading">读取最近报告…</div>}

            {!loading && notFound && !report && (
              <div className="report-empty">
                <div className="report-empty-icon">📭</div>
                <div className="report-empty-title">还没有报告</div>
                <div className="muted">
                  先运行一次部署任务：结束后报告会写到 ~/.bastionshell/deploy-reports/，这里就能查看并「重跑这台」。
                </div>
                {notFoundNote && <div className="muted report-note">（{notFoundNote}）</div>}
                <button type="button" className="btn" onClick={() => void fetchReport()}>
                  ⟳ 重新读取
                </button>
              </div>
            )}

            {loadError && !report && !notFound && (
              <div className="deploy-err-box report-error">
                <div className="deploy-err-title">✗ 读取报告失败</div>
                <div>{loadError}</div>
                <div style={{ marginTop: 8 }}>
                  <button type="button" className="mini-btn" onClick={() => void fetchReport()}>
                    ⟳ 重试
                  </button>
                </div>
              </div>
            )}

            {report && (
              <iframe
                ref={frameRef}
                key={report.key}
                className="report-frame"
                title={`部署报告 ${report.name}`}
                srcDoc={srcDoc}
                sandbox="allow-scripts"
              />
            )}
          </div>

          <div className="modal-actions report-actions">
            <span className="muted report-foot-hint">
              失败主机已置顶；展开主机卡片可点「重跑这台」——会先确认，命中高危命令再确认一次。报告数据来自
              ~/.bastionshell/deploy-reports/last.json。
            </span>
            <button type="button" className="btn" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>
      </div>

      {rerunAsk && (
        <ConfirmDialog
          title={`重跑主机「${rerunAsk.host}」？`}
          confirmLabel={rerunBusy ? '启动中…' : '确认重跑'}
          busy={rerunBusy}
          onCancel={() => {
            if (!rerunBusy) setRerunAsk(null)
          }}
          onConfirm={() => void runRerun(rerunAsk.host)}
        >
          <div>
            将按上次报告对应的任务（<code>lastView.taskUri</code>）重新执行这台主机的所有阶段
            （<code>onlyHosts: [host]</code>）。重跑期间不能并发其他部署；结束后会自动刷新报告。
          </div>
        </ConfirmDialog>
      )}

      {dangerous && (
        <ConfirmDialog
          title="确认重跑高危命令？"
          confirmLabel={rerunBusy ? '启动中…' : '仍要重跑'}
          danger
          busy={rerunBusy}
          onCancel={() => {
            if (!rerunBusy) setDangerous(null)
          }}
          onConfirm={() => void runRerun(dangerous.host, true)}
        >
          <div>
            <div>重跑主机「{dangerous.host}」时将执行以下命中高危规则的命令，<b>确认后才会执行</b>：</div>
            <div className="dp-danger-list">
              {dangerous.hits.length === 0 && <div className="muted">（后端未返回命中详情，仍要重跑请点确认）</div>}
              {dangerous.hits.map((d, i) => {
                const info = describeDangerousHit(d)
                return (
                  <div key={i} className="dp-danger-item">
                    <div className="dp-danger-title">{info.title}</div>
                    {info.lines.length > 0 && (
                      <ul className="dp-danger-lines">
                        {info.lines.map((l, j) => (
                          <li key={j}>{l}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        </ConfirmDialog>
      )}
    </>
  )
}
