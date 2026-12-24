import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  ConnectionProfile,
  DeployDangerousHit,
  DeployFinishedInfo,
  DeployLastReportSummary,
  DeployRunningInfo,
  DeployTaskListResult,
  DeployTaskSummary
} from '../shared/types'
import { callBastion, errText } from '../lib/bastion'
import {
  describeDangerousHit,
  resolveDeployOutcome,
  trackDeployRun
} from '../lib/deployRun'
import { formatElapsed, formatTime, toMillis } from '../lib/format'
import { migrateLegacyDeployTasksShared, type MigrationSummary } from '../lib/deployMigration'
import { DeployTaskEditor, type DeployEditorOpen } from './DeployTaskEditor'
import { ConfirmDialog } from './ConfirmDialog'

interface Props {
  profiles: ConnectionProfile[]
  /** 新建任务时的默认档案（从连接卡片「部署」进入时=该连接档案；侧栏进入=当前活动档案） */
  presetProfile?: string
  onClose: () => void
  /** 打开报告面板（App 负责 DeployReportDialog）；部署失败时自动调用 */
  onOpenReport: () => void
  onToast: (kind: 'info' | 'error' | 'success', text: string) => void
  /** 报告面板关闭/重跑后递增 → 刷新任务列表与最近报告 */
  refreshTick?: number
}

type FinishedBanner = {
  kind: 'success' | 'failed' | 'stopped' | 'unknown'
  okCount: number
  total: number
  at: number
  taskName?: string
}

function targetCountOf(t: DeployTaskSummary): number {
  if (typeof t.targetCount === 'number') return t.targetCount
  if (Array.isArray(t.targets)) return t.targets.length
  if (typeof t.targets === 'number') return t.targets
  return 0
}

function targetTitle(t: DeployTaskSummary): string | undefined {
  return Array.isArray(t.targets) && t.targets.length > 0 ? `目标机：${t.targets.join('、')}` : undefined
}

function stageLineOf(t: DeployTaskSummary): string {
  const stages = t.stages ?? []
  if (t.staged && stages.length > 0) {
    const parts = stages.map((s, i) => {
      const hosts = Array.isArray(s.hosts) ? s.hosts.filter(Boolean) : []
      const hostPart = hosts.length > 0 ? ` · ${hosts.length} 台` : ''
      return `阶段 ${s.no ?? i + 1}${s.name ? `「${s.name}」` : ''}（${s.profileId || '—'}${hostPart}${s.fromTask ? ` · 引用 ${s.fromTask}` : ''}）`
    })
    return `${parts.join(' → ')} · 共 ${targetCountOf(t)} 台`
  }
  const profiles = (t.profileIds ?? []).join('、') || '—'
  return `单阶段 · 档案 ${profiles} · 目标 ${targetCountOf(t)} 台`
}

function taskIsRunning(t: DeployTaskSummary, running: DeployRunningInfo | null): boolean {
  if (t.running === true) return true
  if (t.running && typeof t.running === 'object') return true
  if (!running) return false
  if (running.taskId && running.taskId === t.id) return true
  if (Array.isArray(running.ids) && running.ids.includes(t.id)) return true
  return false
}

/**
 * 部署任务页（0.9.8，替换旧 DeployDialog / runDeploy / runBatchExecute 的 sleep 部署）：
 *   - 任务列表：共享任务（`deployListTasks`），阶段摘要 / 配置错误 ⚠️ / 运行中标记 / 刷新；
 *   - 新建（模板+默认档案）、编辑（JSONC 文本 + 插入 uploads，见 DeployTaskEditor）、删除（确认）；
 *   - 运行：单任务 / 勾选批量（`deployRun`）→ 高危 `needConfirm` 二次确认 → 进度轮询（`deployStatus`）
 *     → 停止（`deployStop`，跑完当前这台后停）→ 结束提示；失败自动打开报告，全成功给「打开报告」；
 *   - 旧 localStorage 部署任务首次打开时迁移到共享任务（成功后清旧 key；跳过/失败保留并汇总）；
 *   - 报告入口：「最近报告」按钮 + 列表里的最近报告摘要。
 */
export function DeployPage({ profiles, presetProfile, onClose, onOpenReport, onToast, refreshTick }: Props) {
  const [tasks, setTasks] = useState<DeployTaskSummary[]>([])
  const [lastReport, setLastReport] = useState<DeployLastReportSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [listError, setListError] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  /** 轮询中（包括刚启动还没拿到 running 的短暂窗口） */
  const [tracking, setTracking] = useState(false)
  const [running, setRunning] = useState<DeployRunningInfo | null>(null)
  const [finishedBanner, setFinishedBanner] = useState<FinishedBanner | null>(null)
  const [errorBox, setErrorBox] = useState<{ title: string; lines: string[] } | null>(null)
  const [dangerous, setDangerous] = useState<{ ids: string[]; hits: DeployDangerousHit[] } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<DeployTaskSummary | null>(null)
  const [editor, setEditor] = useState<DeployEditorOpen | null>(null)
  const [migration, setMigration] = useState<MigrationSummary | null>(null)
  const [migrationBusy, setMigrationBusy] = useState(false)
  const [runBusy, setRunBusy] = useState(false)
  const [stopBusy, setStopBusy] = useState(false)
  /** 已成功发出停止请求（跑完当前这台后停；等 running 变空） */
  const [stopRequested, setStopRequested] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [nowTick, setNowTick] = useState(() => Date.now())

  const mountedRef = useRef(true)
  const profilesRef = useRef(profiles)
  profilesRef.current = profiles
  const trackCancelRef = useRef<(() => void) | null>(null)
  const initRef = useRef(false)
  const lastTickRef = useRef(refreshTick)

  const activeRun = tracking || !!running
  const globalRunning = tracking || !!running

  const applyList = (res: DeployTaskListResult): void => {
    const list = Array.isArray(res.tasks) ? res.tasks : []
    setTasks(list)
    setLastReport(res.lastReport ?? null)
    setListError(null)
    setSelected((prev) => {
      const ids = new Set(list.map((t) => t.id))
      const next = new Set<string>()
      for (const id of prev) if (ids.has(id)) next.add(id)
      return next
    })
  }

  const stopTracking = (): void => {
    if (trackCancelRef.current) {
      try {
        trackCancelRef.current()
      } catch {
        /* ignore */
      }
      trackCancelRef.current = null
    }
  }

  const handleFinished = async (fin: DeployFinishedInfo | null): Promise<void> => {
    trackCancelRef.current = null
    if (mountedRef.current) {
      setTracking(false)
      setRunning(null)
      setStopRequested(false)
    }
    const outcome = await resolveDeployOutcome(fin, () =>
      callBastion('deployLatestReport', (api) => api.deployLatestReport())
    )
    if (!mountedRef.current) return
    setFinishedBanner({
      kind: outcome.kind,
      okCount: outcome.okCount,
      total: outcome.total,
      at: Date.now(),
      taskName: outcome.taskName
    })
    if (outcome.kind === 'failed') {
      onToast('error', `部署失败：成功 ${outcome.okCount}/${outcome.total}，正在打开报告`)
      onOpenReport()
    } else if (outcome.kind === 'stopped') {
      onToast('info', `部署已停止：成功 ${outcome.okCount}/${outcome.total}`)
    } else if (outcome.kind === 'unknown') {
      onToast('info', '部署已结束（未取到运行结果；可点「最近报告」查看）')
    } else {
      onToast('success', `部署完成：成功 ${outcome.okCount}/${outcome.total}`)
    }
    void refreshList(true)
  }

  const startTracking = (startedAt?: number, initialRunning?: DeployRunningInfo | null): void => {
    stopTracking()
    setFinishedBanner(null)
    setStopRequested(false)
    setTracking(true)
    setRunning(initialRunning ?? null)
    trackCancelRef.current = trackDeployRun({
      startedAt: startedAt ?? Date.now(),
      onRunning: (r) => {
        if (!mountedRef.current) return
        setRunning(r)
      },
      onFinished: (fin) => handleFinished(fin)
    })
  }

  const refreshList = async (silent = false): Promise<void> => {
    if (!silent) setLoading(true)
    try {
      const res = await callBastion('deployListTasks', (api) => api.deployListTasks())
      if (!mountedRef.current) return
      if (!res || res.ok === false) {
        setListError((res && res.error) || '读取部署任务失败')
        return
      }
      applyList(res)
      if (res.running && !trackCancelRef.current) {
        startTracking(toMillis(res.running.startedAt) || Date.now(), res.running)
      }
    } catch (e) {
      if (mountedRef.current) setListError(errText(e))
    } finally {
      if (!silent && mountedRef.current) setLoading(false)
    }
  }

  const toastMigration = (s: MigrationSummary): void => {
    if (s.failed.length > 0 || s.skipped.length > 0) {
      onToast(
        s.migrated > 0 ? 'info' : 'error',
        `旧部署任务迁移：成功 ${s.migrated}，跳过 ${s.skipped.length}，失败 ${s.failed.length}` +
          (s.remaining > 0 ? '（未迁移的保留在旧数据里，可修好档案后端内重试）' : '')
      )
    } else {
      onToast('success', `旧部署任务已迁移：${s.migrated} 个（旧 localStorage 数据已清理）`)
    }
  }

  const initPage = async (): Promise<void> => {
    setLoading(true)
    setListError(null)
    try {
      const listRes = await callBastion('deployListTasks', (api) => api.deployListTasks())
      if (!mountedRef.current) return
      if (!listRes || listRes.ok === false) {
        setListError((listRes && listRes.error) || '读取部署任务失败')
        return
      }
      applyList(listRes)
      if (listRes.running && !trackCancelRef.current) {
        startTracking(toMillis(listRes.running.startedAt) || Date.now(), listRes.running)
      }
      // 旧 localStorage 部署任务 → 共享任务（首次打开部署页；成功即清旧 key，跳过/失败保留）
      try {
        let profs = profilesRef.current
        if (profs.length === 0) {
          try {
            const ps = await window.bastion.listProfiles()
            if (Array.isArray(ps)) profs = ps
          } catch {
            /* 档案列表拿不到：迁移会全部按「找不到档案」跳过，保留旧数据 */
          }
        }
        const summary = await migrateLegacyDeployTasksShared(
          profs,
          (listRes.tasks ?? []).map((t) => t.id)
        )
        if (mountedRef.current && summary && summary.attempted > 0) {
          setMigration(summary)
          toastMigration(summary)
        }
        if (summary && summary.migrated > 0 && mountedRef.current) {
          const res2 = await callBastion('deployListTasks', (api) => api.deployListTasks())
          if (mountedRef.current && res2 && res2.ok !== false) {
            applyList(res2)
            if (res2.running && !trackCancelRef.current) {
              startTracking(toMillis(res2.running.startedAt) || Date.now(), res2.running)
            }
          }
        }
      } catch (e) {
        if (mountedRef.current) onToast('error', `旧部署任务迁移出错：${errText(e)}`)
      }
    } catch (e) {
      if (mountedRef.current) setListError(errText(e))
    } finally {
      if (mountedRef.current) setLoading(false)
    }
  }

  // 挂载：初始化 + 卸载清理轮询（StrictMode 下 effect 会双跑：initRef 保证只初始化一次）
  useEffect(() => {
    mountedRef.current = true
    if (!initRef.current) {
      initRef.current = true
      void initPage()
    }
    return () => {
      mountedRef.current = false
      stopTracking()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 报告面板关闭/重跑后：刷新列表与最近报告
  useEffect(() => {
    if (lastTickRef.current === refreshTick) return
    lastTickRef.current = refreshTick
    void refreshList(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick])

  // 运行中每秒刷新已用时间
  useEffect(() => {
    if (!activeRun) return
    setNowTick(Date.now())
    const timer = setInterval(() => setNowTick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [activeRun])

  const showRunFailure = (res: { errors?: string[]; error?: string } | null | undefined, title: string): void => {
    const lines =
      res && Array.isArray(res.errors) && res.errors.length > 0
        ? res.errors
        : res && res.error
          ? [res.error]
          : ['未知错误（后端未返回原因）']
    setErrorBox({ title, lines })
    onToast('error', `${title}：${lines[0]}`)
  }

  const startRun = async (ids: string[]): Promise<void> => {
    if (ids.length === 0) {
      onToast('error', '请先勾选要运行的任务')
      return
    }
    if (globalRunning) {
      onToast('info', '已有部署在运行中（单飞）：请等它结束或先停止')
      return
    }
    if (runBusy) return
    setRunBusy(true)
    setErrorBox(null)
    setFinishedBanner(null)
    try {
      const res = await callBastion('deployRun', (api) => api.deployRun(ids))
      if (!mountedRef.current) return
      if (res && res.needConfirm) {
        setDangerous({ ids, hits: Array.isArray(res.dangerous) ? res.dangerous : [] })
        return
      }
      if (res && res.ok && res.started) {
        onToast('info', `部署已开始（${ids.length} 个任务）`)
        startTracking()
        void refreshList(true)
        return
      }
      showRunFailure(res, '启动部署失败')
    } catch (e) {
      if (mountedRef.current) {
        const msg = errText(e)
        setErrorBox({ title: '启动部署失败', lines: [msg] })
        onToast('error', `启动部署失败：${msg}`)
      }
    } finally {
      if (mountedRef.current) setRunBusy(false)
    }
  }

  const confirmDangerousRun = async (): Promise<void> => {
    const d = dangerous
    if (!d || runBusy) return
    setRunBusy(true)
    try {
      const res = await callBastion('deployRun', (api) => api.deployRun(d.ids, true))
      if (!mountedRef.current) return
      if (res && res.needConfirm) {
        setDangerous({ ids: d.ids, hits: Array.isArray(res.dangerous) ? res.dangerous : [] })
        return
      }
      if (res && res.ok && res.started) {
        setDangerous(null)
        setErrorBox(null)
        setFinishedBanner(null)
        onToast('info', `部署已开始（已确认高危命令，${d.ids.length} 个任务）`)
        startTracking()
        void refreshList(true)
        return
      }
      setDangerous(null)
      showRunFailure(res, '启动部署失败')
    } catch (e) {
      if (mountedRef.current) {
        const msg = errText(e)
        setDangerous(null)
        setErrorBox({ title: '启动部署失败', lines: [msg] })
        onToast('error', `启动部署失败：${msg}`)
      }
    } finally {
      if (mountedRef.current) setRunBusy(false)
    }
  }

  const stopDeploy = async (): Promise<void> => {
    if (stopBusy) return
    setStopBusy(true)
    try {
      const res = await callBastion('deployStop', (api) => api.deployStop())
      if (res && res.ok) {
        setStopRequested(true)
        onToast('info', '已请求停止：跑完当前这台后停，剩余主机与后续阶段标记未执行')
      } else {
        const msg = (res && res.error) || '停止失败（可能当前没有运行中的部署）'
        onToast('error', msg)
        setErrorBox({ title: '停止部署失败', lines: [msg] })
      }
    } catch (e) {
      const msg = errText(e)
      onToast('error', `停止部署失败：${msg}`)
    } finally {
      if (mountedRef.current) setStopBusy(false)
    }
  }

  const onRunOne = (t: DeployTaskSummary): void => {
    if (globalRunning) {
      onToast('info', '已有部署在运行中（单飞）：请等它结束或先停止')
      return
    }
    void startRun([t.id])
  }

  const selectedIds = useMemo(() => tasks.filter((t) => selected.has(t.id)).map((t) => t.id), [tasks, selected])
  const allSelected = tasks.length > 0 && tasks.every((t) => selected.has(t.id))
  const toggleSelect = (id: string): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const toggleSelectAll = (): void => {
    setSelected(allSelected ? new Set() : new Set(tasks.map((t) => t.id)))
  }

  const doDelete = async (): Promise<void> => {
    const task = confirmDelete
    if (!task || deleting) return
    setDeleting(true)
    try {
      const res = await callBastion('deployDeleteTask', (api) => api.deployDeleteTask(task.id))
      if (!mountedRef.current) return
      if (res && res.ok) {
        setConfirmDelete(null)
        setSelected((prev) => {
          const next = new Set(prev)
          next.delete(task.id)
          return next
        })
        onToast('success', `已删除任务「${task.name || task.id}」`)
        void refreshList(true)
      } else {
        const msg = (res && res.error) || '删除失败'
        setConfirmDelete(null)
        setErrorBox({ title: `删除任务「${task.name || task.id}」失败`, lines: [msg] })
        onToast('error', `删除失败：${msg}`)
      }
    } catch (e) {
      const msg = errText(e)
      setConfirmDelete(null)
      setErrorBox({ title: `删除任务「${task.name || task.id}」失败`, lines: [msg] })
      onToast('error', `删除失败：${msg}`)
    } finally {
      if (mountedRef.current) setDeleting(false)
    }
  }

  const retryMigration = async (): Promise<void> => {
    if (migrationBusy) return
    setMigrationBusy(true)
    try {
      let profs = profilesRef.current
      try {
        const ps = await window.bastion.listProfiles()
        if (Array.isArray(ps)) profs = ps
      } catch {
        /* 用当前档案列表 */
      }
      let existingIds = tasks.map((t) => t.id)
      try {
        const lr = await callBastion('deployListTasks', (api) => api.deployListTasks())
        if (lr && lr.ok !== false && mountedRef.current) {
          existingIds = (lr.tasks ?? []).map((t) => t.id)
          applyList(lr)
        }
      } catch {
        /* 用当前列表 */
      }
      const summary = await migrateLegacyDeployTasksShared(profs, existingIds)
      if (!mountedRef.current) return
      if (summary && summary.attempted > 0) {
        setMigration(summary)
        toastMigration(summary)
        if (summary.migrated > 0) await refreshList(true)
      } else {
        setMigration(null)
        onToast('info', '旧数据里已没有待迁移任务')
        await refreshList(true)
      }
    } catch (e) {
      onToast('error', `重试迁移失败：${errText(e)}`)
    } finally {
      if (mountedRef.current) setMigrationBusy(false)
    }
  }

  const defaultProfile = presetProfile || profiles[0]?.name || ''
  const problemTasks = tasks.filter((t) => (t.errors?.length ?? 0) + (t.warnings?.length ?? 0) > 0)

  // 运行中进度派生
  const r = running
  const rDone = r?.done ?? 0
  const rTotal = r?.total ?? 0
  const rPct = rTotal > 0 ? Math.min(100, Math.round((rDone / rTotal) * 100)) : 0
  const rStart = r ? toMillis(r.startedAt) : NaN
  const rElapsed = Number.isFinite(rStart) ? formatElapsed(nowTick - rStart) : '—'
  const stopping = stopRequested || r?.stopping === true

  return (
    <>
      <div className="modal-backdrop" onClick={onClose}>
        <div
          className="modal deploy-page-modal"
          onClick={(e) => e.stopPropagation()}
          role="dialog"
          aria-modal="true"
          aria-label="部署任务"
        >
          <div className="deploy-editor-head">
            <h2>🚀 部署任务</h2>
            <span className="muted dp-head-sub">共享任务 ~/.bastionshell/deploy-tasks/（与 VS Code 扩展共用）</span>
            <span style={{ flex: 1 }} />
            <button
              type="button"
              className="icon-btn"
              title="关闭部署页（正在运行的部署不会被中断，重新打开可继续看进度）"
              onClick={onClose}
            >
              ✕
            </button>
          </div>

          <div className="dp-toolbar">
            <button
              type="button"
              className="btn primary"
              onClick={() => setEditor({ mode: 'new', presetProfile: defaultProfile })}
              disabled={runBusy}
            >
              ＋ 新建任务
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => void startRun(selectedIds)}
              disabled={selectedIds.length === 0 || globalRunning || runBusy}
              title={
                globalRunning
                  ? '已有部署在运行中（单飞）：等它结束或先停止'
                  : selectedIds.length === 0
                    ? '先勾选任务（可多选，按列表顺序串行执行）'
                    : '批量运行勾选的任务（串行，单飞）'
              }
            >
              ▶ 运行选中（{selectedIds.length}）
            </button>
            <button
              type="button"
              className="mini-btn"
              onClick={toggleSelectAll}
              disabled={tasks.length === 0}
              title="全选 / 取消全选"
            >
              {allSelected ? '取消全选' : '全选'}
            </button>
            <span style={{ flex: 1 }} />
            <button type="button" className="mini-btn" onClick={() => void refreshList()} disabled={loading}>
              {loading ? '刷新中…' : '⟳ 刷新'}
            </button>
            <button
              type="button"
              className="mini-btn"
              onClick={onOpenReport}
              title="打开最近一次部署报告（失败自动打开；也可从这里手动打开）"
            >
              📄 最近报告
            </button>
            <button type="button" className="btn" onClick={onClose}>
              关闭
            </button>
          </div>

          <div className="dp-body">
            {migration && (
              <div className="dp-migration">
                <div className="dp-migration-head">
                  <b>📦 旧版部署任务迁移</b>
                  <span className="muted">
                    共 {migration.attempted} 个旧任务：成功 {migration.migrated}，跳过 {migration.skipped.length}，失败{' '}
                    {migration.failed.length}
                    {migration.remaining > 0 ? `；还有 ${migration.remaining} 个保留在旧 localStorage 数据中` : '；旧 localStorage 数据已清理'}
                  </span>
                  <span style={{ flex: 1 }} />
                  {migration.remaining > 0 && (
                    <button
                      type="button"
                      className="mini-btn"
                      onClick={() => void retryMigration()}
                      disabled={migrationBusy}
                      title="修好对应档案/后端后，重试迁移剩余旧任务"
                    >
                      {migrationBusy ? '迁移中…' : '⟳ 重试迁移'}
                    </button>
                  )}
                  <button type="button" className="icon-btn" title="收起迁移结果" onClick={() => setMigration(null)}>
                    ✕
                  </button>
                </div>
                {migration.migratedNames.length > 0 && (
                  <div className="dp-migration-line ok">✓ 已迁移：{migration.migratedNames.join('、')}</div>
                )}
                {migration.skipped.map((s, i) => (
                  <div key={`ms-${i}`} className="dp-migration-line warn">
                    ⚠ 跳过「{s.name}」：{s.reason}
                  </div>
                ))}
                {migration.failed.map((f, i) => (
                  <div key={`mf-${i}`} className="dp-migration-line bad">
                    ✗ 失败「{f.name}」：{f.reason}
                  </div>
                ))}
                {migration.remaining > 0 && (
                  <div className="muted" style={{ fontSize: 11 }}>
                    跳过的任务通常是旧任务所属档案在当前档案列表里找不到：建好同名档案后点「重试迁移」即可（旧数据不会被删）。
                  </div>
                )}
              </div>
            )}

            <div className="dp-last-report">
              {lastReport ? (
                <>
                  <span>
                    📄 最近报告：<b>{lastReport.name}</b> · 成功 {lastReport.okCount}/{lastReport.total}
                    {lastReport.unit ? ` ${lastReport.unit}` : ''} · {formatTime(lastReport.at)}
                  </span>
                  <button type="button" className="mini-btn" onClick={onOpenReport}>
                    打开报告
                  </button>
                </>
              ) : (
                <span className="muted">📄 暂无部署报告（运行一次部署任务后会生成到 ~/.bastionshell/deploy-reports/）</span>
              )}
            </div>

            {errorBox && (
              <div className="deploy-err-box dp-error-box">
                <div className="dp-error-head">
                  <span className="deploy-err-title">✗ {errorBox.title}</span>
                  <span style={{ flex: 1 }} />
                  <button type="button" className="icon-btn" title="收起" onClick={() => setErrorBox(null)}>
                    ✕
                  </button>
                </div>
                <ul className="deploy-issue-list">
                  {errorBox.lines.map((l, i) => (
                    <li key={i}>{l}</li>
                  ))}
                </ul>
              </div>
            )}

            {finishedBanner && (
              <div className={`dp-finished ${finishedBanner.kind}`}>
                <span className="dp-finished-icon">
                  {finishedBanner.kind === 'success'
                    ? '✅'
                    : finishedBanner.kind === 'failed'
                      ? '❌'
                      : finishedBanner.kind === 'stopped'
                        ? '⏹'
                        : 'ℹ️'}
                </span>
                <span className="dp-finished-text">
                  {finishedBanner.kind === 'success' &&
                    `部署完成：成功 ${finishedBanner.okCount}/${finishedBanner.total}${finishedBanner.taskName ? ` · ${finishedBanner.taskName}` : ''}`}
                  {finishedBanner.kind === 'failed' &&
                    `部署失败：成功 ${finishedBanner.okCount}/${finishedBanner.total}（报告已自动打开）`}
                  {finishedBanner.kind === 'stopped' && `部署已停止：成功 ${finishedBanner.okCount}/${finishedBanner.total}`}
                  {finishedBanner.kind === 'unknown' && '部署已结束（未取到运行结果；可点「最近报告」查看）'}
                </span>
                <span className="muted dp-finished-time">{formatTime(finishedBanner.at)}</span>
                <span style={{ flex: 1 }} />
                <button type="button" className="mini-btn" onClick={onOpenReport}>
                  📄 打开报告
                </button>
                <button type="button" className="icon-btn" title="收起" onClick={() => setFinishedBanner(null)}>
                  ✕
                </button>
              </div>
            )}

            {(tracking || running) && (
              <div className="dp-progress">
                <div className="dp-progress-head">
                  {r ? (
                    <>
                      <span className="dp-progress-title">
                        🚀 正在部署{r.taskName ? `「${r.taskName}」` : ''}
                      </span>
                      <span className="dp-progress-stage">
                        阶段 {r.stageNo ?? '?'}/{r.stageCount ?? '?'}
                        {r.stageName ? `「${r.stageName}」` : ''}
                      </span>
                      <span className="dp-progress-host">当前主机：{r.currentHost || '—'}</span>
                    </>
                  ) : (
                    <span className="dp-progress-title">🚀 正在启动部署…（等待后端状态）</span>
                  )}
                  <span style={{ flex: 1 }} />
                  <span className="muted">已用 {rElapsed}</span>
                  <button
                    type="button"
                    className="mini-btn danger"
                    onClick={() => void stopDeploy()}
                    disabled={stopBusy || !r || stopping}
                    title={
                      stopping
                        ? '已请求停止：正在等当前这台跑完，剩余主机与后续阶段会标记未执行'
                        : r
                        ? '停止部署：跑完当前这台后停，剩余主机与后续阶段标记未执行'
                        : '还没拿到运行状态，稍候可点停止'
                    }
                  >
                    {stopping ? '⏳ 停止中…' : stopBusy ? '停止中…' : '⏹ 停止'}
                  </button>
                </div>
                <div className="dp-progress-bar">
                  <div className="dp-progress-fill" style={{ width: `${rPct}%` }} />
                </div>
                <div className="dp-progress-stats">
                  进度 {rDone}/{rTotal}
                  {rTotal > 0 ? `（${rPct}%）` : ''} · ✓ 成功 {r?.ok ?? 0} · ✗ 失败 {r?.failed ?? 0} · ⏭ 跳过{' '}
                  {r?.skipped ?? 0}
                  {stopping ? ' · ⏳ 已请求停止（跑完当前这台后停）' : ''}
                  {r?.ids && r.ids.length > 0 ? ` · 任务 id：${r.ids.join('、')}` : ''}
                </div>
              </div>
            )}

            {listError && (
              <div className="deploy-err-box">
                <div className="deploy-err-title">✗ 读取部署任务失败</div>
                <div>{listError}</div>
                <div style={{ marginTop: 8 }}>
                  <button type="button" className="mini-btn" onClick={() => void refreshList()}>
                    ⟳ 重试
                  </button>
                </div>
              </div>
            )}

            {loading && tasks.length === 0 && !listError && <div className="muted dp-loading">读取共享部署任务…</div>}

            {!loading && !listError && tasks.length === 0 && (
              <div className="dp-empty">
                <div>还没有共享部署任务</div>
                <div className="muted">
                  点「＋ 新建任务」创建；旧版桌面端存在本机 localStorage 的部署任务会在首次打开本页时自动迁移过来。
                </div>
              </div>
            )}

            {tasks.length > 0 && (
              <div className="dp-task-list">
                {tasks.map((t) => {
                  const isRunning = taskIsRunning(t, running)
                  const errors = t.errors ?? []
                  const warnings = t.warnings ?? []
                  const checked = selected.has(t.id)
                  return (
                    <div
                      key={t.id}
                      className={`dp-task ${checked ? 'checked' : ''} ${isRunning ? 'running' : ''}`}
                      onDoubleClick={() => {
                        if (!isRunning) setEditor({ mode: 'edit', id: t.id })
                      }}
                    >
                      <input
                        type="checkbox"
                        className="dp-check"
                        checked={checked}
                        onChange={() => toggleSelect(t.id)}
                        title="勾选后可点「运行选中」批量运行"
                        aria-label={`选择任务 ${t.name || t.id}`}
                      />
                      <div className="dp-task-main">
                        <div className="dp-task-title-row">
                          <span className="dp-task-name" title={t.name}>
                            {t.name || '（未命名）'}
                          </span>
                          <span className="dp-task-id" title={`任务 ID（文件名）：${t.id}`}>
                            {t.id}
                          </span>
                          {isRunning && <span className="dp-badge running">⟳ 运行中</span>}
                          {errors.length > 0 && (
                            <span
                              className="dp-badge err"
                              title={`配置错误（${errors.length}）：\n${errors.join('\n')}`}
                            >
                              ⚠️ {errors.length} 个配置错误
                            </span>
                          )}
                          {warnings.length > 0 && (
                            <span
                              className="dp-badge warn"
                              title={`警告（${warnings.length}）：\n${warnings.join('\n')}`}
                            >
                              ⚠ {warnings.length} 个警告
                            </span>
                          )}
                        </div>
                        <div className="dp-task-stages" title={targetTitle(t)}>
                          {stageLineOf(t)}
                        </div>
                      </div>
                      <div className="dp-task-actions" onDoubleClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className="mini-btn"
                          onClick={() => onRunOne(t)}
                          disabled={globalRunning || runBusy}
                          title={
                            globalRunning
                              ? '已有部署在运行中（单飞）：等它结束或先停止'
                              : errors.length > 0
                                ? '任务有配置错误：运行会失败并展示错误列表，建议先编辑修复'
                                : '运行这个任务'
                          }
                        >
                          ▶ 运行
                        </button>
                        <button
                          type="button"
                          className="mini-btn"
                          onClick={() => setEditor({ mode: 'edit', id: t.id })}
                          disabled={runBusy || isRunning}
                          title={isRunning ? '任务运行中，暂不能编辑' : '编辑 JSONC 文本 / 插入上传文件'}
                        >
                          ✎ 编辑
                        </button>
                        <button
                          type="button"
                          className="mini-btn danger"
                          onClick={() => setConfirmDelete(t)}
                          disabled={deleting || isRunning}
                          title={isRunning ? '任务运行中不能删除' : '删除任务（会二次确认）'}
                        >
                          🗑 删除
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}

            {problemTasks.length > 0 && (
              <div className="dp-issues">
                <div className="dp-issues-title">⚠️ 配置检查（有错误 / 警告的任务）</div>
                {problemTasks.map((t) => (
                  <div key={t.id} className="dp-issue-task">
                    <div className="dp-issue-task-name">
                      {t.name || '（未命名）'} <span className="muted">（{t.id}）</span>
                    </div>
                    {(t.errors ?? []).map((e, i) => (
                      <div key={`e-${i}`} className="dp-issue-line err">
                        ✗ {e}
                      </div>
                    ))}
                    {(t.warnings ?? []).map((w, i) => (
                      <div key={`w-${i}`} className="dp-issue-line warn">
                        ⚠ {w}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}

            <div className="muted dp-foot-hint">
              说明：运行在后台进行（关闭本页不打断）；同一时间只允许一个部署（单飞）；阶段按顺序执行，失败默认拦后续阶段
              （阶段可写 <code>continueOnError: true</code>）；失败自动打开报告，全成功可点「打开报告」。
            </div>
          </div>
        </div>
      </div>

      {editor && (
        <DeployTaskEditor
          open={editor}
          profiles={profiles}
          onClose={() => setEditor(null)}
          onSaved={() => {
            void refreshList(true)
          }}
          onToast={onToast}
        />
      )}

      {confirmDelete && (
        <ConfirmDialog
          title={`删除任务「${confirmDelete.name || confirmDelete.id}」？`}
          confirmLabel="删除"
          danger
          busy={deleting}
          onCancel={() => {
            if (!deleting) setConfirmDelete(null)
          }}
          onConfirm={() => void doDelete()}
        >
          <div>
            将删除共享任务文件 <code>{confirmDelete.id}.jsonc</code>（~/.bastionshell/deploy-tasks/），不可恢复。
            正在运行中的任务不能删除。
          </div>
        </ConfirmDialog>
      )}

      {dangerous && (
        <ConfirmDialog
          title="确认运行高危命令？"
          confirmLabel={runBusy ? '启动中…' : `仍要运行（${dangerous.ids.length} 个任务）`}
          danger
          busy={runBusy}
          onCancel={() => {
            if (!runBusy) setDangerous(null)
          }}
          onConfirm={() => void confirmDangerousRun()}
        >
          <div>
            <div>以下命令命中高危规则，<b>确认后才会执行</b>。请逐条核对：</div>
            <div className="dp-danger-list">
              {dangerous.hits.length === 0 && <div className="muted">（后端未返回命中详情，仍要运行请点确认）</div>}
              {dangerous.hits.map((d, i) => {
                const info = describeDangerousHit(d)
                return (
                  <div key={i} className="dp-danger-item">
                    <div className="dp-danger-title">{info.title}</div>
                    {info.lines.length > 0 ? (
                      <ul className="dp-danger-lines">
                        {info.lines.map((l, j) => (
                          <li key={j}>{l}</li>
                        ))}
                      </ul>
                    ) : null}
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
