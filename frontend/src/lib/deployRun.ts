/**
 * 部署运行追踪（纯逻辑 + 轮询；除 `window.bastion.deployStatus` 默认取数外无 DOM 依赖，可 node 测试）。
 *
 * 为什么不用 setInterval 单飞：部署状态接口有单飞语义，轮询只需串行（上一轮返回后再排下一轮），
 * 用 setTimeout 链避免慢请求堆叠；`finished` 只在真正跑完后刷新，所以用
 * 「看到过 running → running 变空」+「finished.at 新鲜度」判断这一次运行结束。
 */
import type {
  DeployDangerousHit,
  DeployFinishedInfo,
  DeployReportResult,
  DeployRunningInfo,
  DeployStatusResult
} from '../shared/types'

/** `at`（毫秒数 / ISO 字符串）→ 毫秒；解析不了返回 NaN（与 lib/format.ts 的 toMillis 同规则，内联保持本模块可单测） */
function toMillis(at: number | string | undefined | null): number {
  if (typeof at === 'number') return Number.isFinite(at) ? at : NaN
  if (typeof at === 'string' && at.trim()) {
    const n = Number(at)
    if (Number.isFinite(n)) return n
    const t = Date.parse(at)
    return Number.isFinite(t) ? t : NaN
  }
  return NaN
}

export interface DangerousLine {
  title: string
  lines: string[]
}

/** 高危命中 → 确认框里可读的标题 + 逐条原因（兼容 T3 的 `{id,why,matched}` 对象与纯字符串） */
export function describeDangerousHit(d: DeployDangerousHit): DangerousLine {
  const lines: string[] = []
  const hits = Array.isArray(d.hits) ? d.hits : []
  for (const h of hits) {
    if (typeof h === 'string') {
      const s = h.trim()
      if (s) lines.push(`· ${s}`)
      continue
    }
    if (!h || typeof h !== 'object') continue
    const why = String(h.why ?? '').trim()
    const matched = String(h.matched ?? '').trim()
    if (why && matched) lines.push(`· ${why} —— 命中 \`${matched}\``)
    else if (why) lines.push(`· ${why}`)
    else if (matched) lines.push(`· 命中 \`${matched}\``)
  }
  if (lines.length === 0 && d.detail) {
    for (const l of String(d.detail).split(/\r?\n/)) {
      const s = l.trim()
      if (s) lines.push(s.startsWith('·') ? s : `· ${s}`)
    }
  }
  const stageName = String(d.stageName ?? '').trim()
  const fallback = `阶段 ${d.stage ?? '?'}${stageName ? `「${stageName}」` : ''}`
  const title = String(d.label ?? '').trim() || fallback
  return { title, lines }
}

export interface DeployOutcome {
  kind: 'success' | 'failed' | 'stopped' | 'unknown'
  okCount: number
  total: number
  taskName?: string
}

/**
 * 把 `finished`（可能为 null：服务重启/接口没带 finished）归一成 UI 结果：
 *   - 有 finished：`stopped` → stopped；有 error 或 okCount < total → failed；否则 success；
 *   - 没 finished：退回读最新报告（`/api/deploy/report/latest`）按 okCount/total 判断；读不到 → unknown。
 */
export async function resolveDeployOutcome(
  fin: DeployFinishedInfo | null,
  fetchLatestReport: () => Promise<DeployReportResult>
): Promise<DeployOutcome> {
  if (fin) {
    const okCount = Number.isFinite(Number(fin.okCount)) ? Number(fin.okCount) : 0
    const total = Number.isFinite(Number(fin.total)) ? Number(fin.total) : 0
    const stopped = fin.stopped === true
    const failed = !stopped && (!!fin.error || okCount < total)
    return {
      kind: stopped ? 'stopped' : failed ? 'failed' : 'success',
      okCount,
      total,
      taskName: fin.taskName
    }
  }
  try {
    const r = await fetchLatestReport()
    if (r && r.ok && (r.html || r.view)) {
      const okCount = Number(r.okCount ?? r.view?.okCount ?? 0)
      const total = Number(r.total ?? r.view?.total ?? 0)
      return {
        kind: okCount < total ? 'failed' : 'success',
        okCount: Number.isFinite(okCount) ? okCount : 0,
        total: Number.isFinite(total) ? total : 0,
        taskName: r.name ?? r.view?.name
      }
    }
  } catch {
    /* 读不到报告：按 unknown 处理，不误报成功/失败 */
  }
  return { kind: 'unknown', okCount: 0, total: 0 }
}

export interface TrackDeployOptions {
  /** 本次运行开始时间（毫秒）；用来判断 finished.at 是否是这一次的结果 */
  startedAt?: number
  /** 运行中轮询间隔（默认 700ms） */
  intervalMs?: number
  /** 首次轮询延迟（默认 250ms，给后端一点时间把 running 置上） */
  initialDelayMs?: number
  /** 取状态（默认 `window.bastion.deployStatus`；测试可注入） */
  fetchStatus?: () => Promise<DeployStatusResult>
  onRunning?: (running: DeployRunningInfo | null) => void
  /** 运行结束（只回调一次）；`finished` 为 null 表示接口没给本次 finished（调用方可用报告兜底） */
  onFinished: (finished: DeployFinishedInfo | null, lastRunning: DeployRunningInfo | null) => void | Promise<void>
}

/** 返回取消函数（组件卸载 / 关闭页面时调用；停掉 timer 且不再回调） */
export function trackDeployRun(opts: TrackDeployOptions): () => void {
  const interval = Math.max(100, opts.intervalMs ?? 700)
  const initialDelay = Math.max(0, opts.initialDelayMs ?? 250)
  const fetchStatus = opts.fetchStatus ?? (() => window.bastion.deployStatus())
  const startedAt = opts.startedAt ?? Date.now()
  let stopped = false
  let sawRunning = false
  let emptyPolls = 0
  let netFailures = 0
  let lastRunning: DeployRunningInfo | null = null
  let timer: ReturnType<typeof setTimeout> | undefined

  const finish = async (fin: DeployFinishedInfo | null): Promise<void> => {
    if (stopped) return
    stopped = true
    if (timer) clearTimeout(timer)
    timer = undefined
    try {
      await opts.onFinished(fin, lastRunning)
    } catch {
      /* 回调异常不向上抛（轮询已停） */
    }
  }

  const schedule = (delay: number): void => {
    if (stopped) return
    timer = setTimeout(() => {
      void tick()
    }, delay)
  }

  const tick = async (): Promise<void> => {
    if (stopped) return
    let st: DeployStatusResult | null = null
    try {
      st = await fetchStatus()
    } catch {
      // 网络异常：st 保持 null，由下面的 else 分支统一计数（避免重复累加）
      st = null
    }
    if (stopped) return
    if (st && st.running) {
      netFailures = 0
      sawRunning = true
      emptyPolls = 0
      lastRunning = st.running
      try {
        opts.onRunning?.(st.running)
      } catch {
        /* ignore */
      }
      schedule(interval)
      return
    }
    if (st && st.ok !== false) {
      netFailures = 0
      try {
        opts.onRunning?.(null)
      } catch {
        /* ignore */
      }
      emptyPolls++
      const fin = st.finished ?? null
      const finAt = fin ? toMillis(fin.at) : NaN
      const fresh = !!fin && (!Number.isFinite(finAt) || finAt >= startedAt - 3000)
      // 结束判定：
      //   - 看到过 running：running 变空即结束（finished 存在就立刻用，不存在再空轮询一轮兜底）；
      //   - 没看到 running 但 finished 是**本次**的（秒完成：finished.at 新鲜）→ 立刻结束（不等 4 轮，
      //     否则每次秒结束的部署都要白等 2 秒多才弹结果）；
      //   - 没看到 running 且没有新鲜的 finished（启动慢 / 接口没带 finished）→ 空轮询 4 次（约 2.6s）兜底。
      const ready = sawRunning ? !!fin || emptyPolls >= 1 : fresh ? true : emptyPolls >= 4
      if (ready) {
        const out = fin && (fresh || sawRunning) ? fin : null
        await finish(out)
        return
      }
    } else {
      netFailures++
      if (netFailures >= 5) {
        await finish(null)
        return
      }
    }
    schedule(interval)
  }

  schedule(initialDelay)
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
    timer = undefined
  }
}
