import { useCallback, useEffect, useRef, useState } from 'react'
import { CliShellView } from './components/CliShellView'
import { CliGroupDialog } from './components/CliGroupDialog'
import { CliPasswordDialog } from './components/CliPasswordDialog'
import type { AuthPromptPayload, ConnectionProfile } from './shared/types'
import { ConnectDialog, ConnectDialogResult } from './components/ConnectDialog'
import { AuthPromptDialog } from './components/AuthPromptDialog'
import { QuickCommandsDialog } from './components/QuickCommandsDialog'
import { HighlightRulesDialog } from './components/HighlightRulesDialog'
import { ThemeDialog } from './components/ThemeDialog'
import { BatchConnectDialog } from './components/BatchConnectDialog'
import { SplitPane } from './components/SplitPane'
import { BroadcastBar } from './components/BroadcastBar'
import { SyncDialog } from './components/SyncDialog'
import { PortsPanel } from './components/PortsPanel'
import { AiAccessDialog } from './components/AiAccessDialog'
import { CredentialDialog } from './components/CredentialDialog'
import type { AiAccess } from './shared/types'
import { DeployPage } from './components/DeployPage'
import { DeployReportDialog } from './components/DeployReportDialog'
import { SshConfigImportDialog } from './components/SshConfigImportDialog'
import { TransferHistoryDialog } from './components/TransferHistoryDialog'
import { MonitorBar } from './components/MonitorBar'
import { bus } from './lib/bus'
import { errText } from './lib/bastion'
import { findGroupOfSession, collectGroupIds } from './lib/groupTree'
import { getTerminalManager } from './lib/terminalManager'
import { useTabsStore } from './store/tabs'
import { useSplitStore } from './store/split'
import { useConnectionsStore, userClosedIds, ConnectionInfo } from './store/connections'
import { useBroadcastStore } from './store/broadcast'
import { usePrefsStore } from './store/prefs'
import { useTransfersStore } from './store/transfers'
import { useTerminalInfoStore } from './store/terminalInfo'
import { useUploadStore, OVERWRITE_LABEL, OVERWRITE_HINT } from './store/upload'
import { useReadOnlyStore } from './store/readOnly'
import { initSubscriptions } from './store/subscriptions'

interface Toast {
  id: number
  kind: 'info' | 'error' | 'success'
  text: string
}

let toastSeq = 1

const statusText = (s: ConnectionInfo['status']): string =>
  ({
    connecting: '连接中…',
    connected: '已认证 · 可复用',
    reconnecting: '掉线 · 自动重连中',
    closed: '已断开'
  })[s]

// 领域事件订阅一次（模块级，StrictMode 安全）
initSubscriptions()

export default function App() {
  // ---- store 快照 ----
  const profiles = usePrefsStore((s) => s.profiles)
  const quickCommands = usePrefsStore((s) => s.quickCommands)
  const highlightRules = usePrefsStore((s) => s.highlightRules)
  const theme = usePrefsStore((s) => s.theme)
  const connections = useConnectionsStore((s) => s.connections)
  const tabs = useTabsStore((s) => s.tabs)
  const activeTabId = useTabsStore((s) => s.activeTabId)
  const pendingOpen = useTabsStore((s) => s.pendingOpen)
  const broadcastIds = useBroadcastStore((s) => s.ids)
  const broadcastMaster = useBroadcastStore((s) => s.master)
  const tree = useSplitStore((s) => s.tree)
  const groups = useSplitStore((s) => s.groups)
  const focusedGroupId = useSplitStore((s) => s.focusedGroupId)
  const transfers = useTransfersStore((s) => s.transfers)
  const termSizes = useTerminalInfoStore((s) => s.sizes)
  const uploadOverwrite = useUploadStore((s) => s.overwrite)
  const readOnlyIds = useReadOnlyStore((s) => s.ids)

  // ---- App 本地状态（弹窗/瞬态）----
  const [showConnect, setShowConnect] = useState<{ open: boolean; preset?: ConnectionProfile }>({ open: false })
  const [authPrompt, setAuthPrompt] = useState<AuthPromptPayload | null>(null)
  const [promptQueue, setPromptQueue] = useState<AuthPromptPayload[]>([])
  const [toasts, setToasts] = useState<Toast[]>([])
  const [diagnoseMsg, setDiagnoseMsg] = useState<string | null>(null)
  const [showQcManager, setShowQcManager] = useState(false)
  const [showHlManager, setShowHlManager] = useState(false)
  const [showTheme, setShowTheme] = useState(false)
  const [showSync, setShowSync] = useState(false)
  const [showPorts, setShowPorts] = useState<{ connectionId: string; profileId: string } | null>(null)
  const [showAiAccess, setShowAiAccess] = useState(false)
  const [showCredentials, setShowCredentials] = useState(false)
  // B2：CLI 薄壳（web 终端）当前打开的档案名；null = 未打开
  const [cliShellProfiles, setCliShellProfiles] = useState<string[] | null>(null)
  const [cliShellUrl, setCliShellUrl] = useState<string | null>(null)
  const [showCliGroup, setShowCliGroup] = useState(false)
  // ⚡ 单条：密码认证的档案先问一次密码（GUI 下 CLI 没控制台）
  const [cliPwProfile, setCliPwProfile] = useState<string | null>(null)
  const [aiAccess, setAiAccess] = useState<AiAccess | null>(null)

  /** 打开「AI 访问」：先拉一次数据再显示（解绑后也走它刷新） */
  const openAiAccess = async (): Promise<void> => {
    try {
      const data = await window.bastion.getAiAccess()
      setAiAccess(data)
      setShowAiAccess(true)
    } catch {
      /* 后端没起来时静默：页面会显示读取失败 */
    }
  }
  /** 部署任务页（0.9.8：替换旧 DeployDialog；presetProfile=新建任务默认档案） */
  const [showDeploy, setShowDeploy] = useState<{ presetProfile?: string } | null>(null)
  /** 部署报告面板（失败自动打开 / 侧栏「报告」/ 部署页「最近报告」） */
  const [showReport, setShowReport] = useState(false)
  /** 报告关闭/重跑后递增 → 部署页刷新列表与最近报告 */
  const [deployRefreshTick, setDeployRefreshTick] = useState(0)
  const [showSshImport, setShowSshImport] = useState(false)
  const [showTransferHistory, setShowTransferHistory] = useState(false)
  const [batchTarget, setBatchTarget] = useState<ConnectionInfo | null>(null)
  const [uiTheme, setUiTheme] = useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem('bastion-shell-ui-theme') === 'dark' ? 'dark' : 'light'
    } catch {
      return 'light'
    }
  })

  useEffect(() => {
    document.body.setAttribute('data-ui-theme', uiTheme)
    try {
      localStorage.setItem('bastion-shell-ui-theme', uiTheme)
    } catch {
      /* ignore */
    }
  }, [uiTheme])

  const toast = useCallback((kind: Toast['kind'], text: string) => {
    const id = toastSeq++
    setToasts((t) => [...t, { id, kind, text }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6000)
  }, [])

  // ---- 总线订阅 ----
  useEffect(() => {
    const offToast = bus.on('ui:toast', (p) => toast(p.kind, p.text))
    const offClosed = bus.on('conn:closed', (p) => {
      setPromptQueue((q) => q.filter((x) => x.connectionId !== p.connectionId))
      setAuthPrompt((a) => (a && a.connectionId === p.connectionId ? null : a))
    })
    return () => {
      offToast()
      offClosed()
    }
  }, [toast])

  // ---- 认证提示队列 ----
  useEffect(() => {
    const offPrompt = window.bastion.onAuthPrompt((p) => {
      setPromptQueue((q) => (q.some((x) => x.nonce === p.nonce) ? q : [...q, p]))
    })
    return offPrompt
  }, [])

  useEffect(() => {
    if (!authPrompt && promptQueue.length > 0) {
      setAuthPrompt(promptQueue[0])
      setPromptQueue((q) => q.slice(1))
    }
  }, [authPrompt, promptQueue])

  // ---- 渲染层错误上报 ----
  useEffect(() => {
    const onErr = (e: ErrorEvent): void => {
      window.bastion.logToMain('error', `uncaught: ${e.message ?? String(e.error)}`)
    }
    const onRej = (e: PromiseRejectionEvent): void => {
      window.bastion.logToMain('error', `unhandledrejection: ${String(e.reason)}`)
    }
    window.addEventListener('error', onErr)
    window.addEventListener('unhandledrejection', onRej)
    return () => {
      window.removeEventListener('error', onErr)
      window.removeEventListener('unhandledrejection', onRej)
    }
  }, [])

  // ---- 布局变化后自动重新适配所有终端 ----
  // 分屏/合并/跨组移动会卸载重建 GroupView，flex 布局跨多帧才稳定；
  // 树一变等 150ms + 双 rAF（再等两帧）强制 fit，兜底 ResizeObserver 没抓到最终尺寸的情况。
  useEffect(() => {
    const t = setTimeout(() => {
      requestAnimationFrame(() => requestAnimationFrame(() => getTerminalManager().fitAll()))
    }, 150)
    return () => clearTimeout(t)
  }, [tree])

  // ---- 新会话：开会话 + 入聚焦组（编辑组语义）----
  const openSessionFor = useCallback(
    async (conn: ConnectionInfo) => {
      try {
        const { sessionId } = await window.bastion.openSession({ connectionId: conn.id, cols: 100, rows: 30 })
        useTabsStore.getState().addTab(conn.id, sessionId, `${conn.username}@${conn.host}`)
        useSplitStore.getState().addSession(sessionId)
        // 诊断：记录开会话后的标签/分组全貌，便于定位"新会话夺舍老窗口"
        const t = useTabsStore.getState()
        const g = useSplitStore.getState()
        window.bastion.logToMain(
          'info',
          `[open-session] sid=${sessionId.slice(0, 8)} tabs=[${t.tabs.map((x) => x.sessionId.slice(0, 8)).join(',')}] groups=${Object.values(g.groups)
            .map((gr) => `[${gr.sessionIds.map((s) => s.slice(0, 8)).join(',')}]`)
            .join(' ')}`
        )
      } catch (err) {
        toast('error', `打开会话失败: ${err instanceof Error ? err.message : String(err)}`)
      }
    },
    [toast]
  )

  // ---- 自动重连场景：等 connected 状态再开第一个会话 ----
  useEffect(() => {
    if (pendingOpen.length === 0) return
    for (const id of [...pendingOpen]) {
      const c = connections.find((x) => x.id === id)
      if (!c) continue
      if (c.status === 'connected') {
        useTabsStore.getState().removePendingOpen(id)
        void openSessionFor(c)
      } else if (c.status === 'closed') {
        useTabsStore.getState().removePendingOpen(id)
      }
    }
  }, [pendingOpen, connections, openSessionFor])

  // ---- 认证应答 ----
  const submitAuth = useCallback(
    (value: string) => {
      if (!authPrompt) return
      const p = authPrompt
      setAuthPrompt(null)
      void window.bastion.answerAuth(p.nonce, value)
    },
    [authPrompt]
  )

  const cancelAuth = useCallback(() => {
    if (!authPrompt) return
    const p = authPrompt
    setAuthPrompt(null)
    void window.bastion.answerAuth(p.nonce, null)
  }, [authPrompt])

  // ---- 原窗口重开（冻结标签 🔌）：终端换绑保留历史，无需重新分屏 ----
  const reopenForRef = useRef<string | null>(null)

  const reopenInPlace = useCallback(
    async (oldSessionId: string, connectionId: string) => {
      try {
        const { sessionId: newSessionId } = await window.bastion.openSession({
          connectionId,
          cols: 100,
          rows: 30
        })
        getTerminalManager().rebindSession(oldSessionId, newSessionId)
        useTabsStore.getState().rebindTab(oldSessionId, newSessionId)
        useSplitStore.getState().replaceSessionId(oldSessionId, newSessionId)
        toast('success', '已在本窗口重开新会话（历史记录保留）')
      } catch (err) {
        toast('error', `原窗口重开失败: ${err instanceof Error ? err.message : String(err)}`)
      }
    },
    [toast]
  )

  const requestReopen = useCallback(
    (sessionId: string) => {
      const tab = useTabsStore.getState().tabs.find((t) => t.sessionId === sessionId)
      if (!tab || !tab.closed) return
      const conn = useConnectionsStore.getState().connections.find((c) => c.id === tab.connectionId)
      if (conn && conn.status === 'connected') {
        // 连接还活着：直接在同一连接上开新会话接回本窗口
        void reopenInPlace(sessionId, conn.id)
        return
      }
      if (conn && conn.status === 'reconnecting') {
        toast('info', '该连接正在自动重连中，稍候再试')
        return
      }
      if (!conn?.profile) {
        toast('error', '该会话所属连接已不存在，无法原窗口重开')
        return
      }
      // 连接已断开：带档案打开连接弹窗，认证成功后自动接回本窗口
      reopenForRef.current = sessionId
      setShowConnect({ open: true, preset: conn.profile })
    },
    [toast, reopenInPlace]
  )

  // ---- 连接 ----
  const connect = useCallback(
    async (profile: ConnectionProfile, opts: ConnectDialogResult, reopenSessionId?: string | null) => {
      const pendingId = `pending-${Date.now()}`
      const info: ConnectionInfo = { id: pendingId, host: profile.host, username: profile.username, profile, status: 'connecting' }
      const upsert = useConnectionsStore.getState().upsert
      upsert(pendingId, info)
      try {
        const connRes = await window.bastion.connect({
          profile,
          password: opts.password,
          bastionMode: 'menu',
          autoReconnect: opts.autoReconnect,
          useStoredPassword: opts.useStoredPassword,
          savePassword: opts.savePassword,
          authMethod: opts.authMethod,
          privateKeyPath: opts.privateKeyPath,
          passphrase: opts.passphrase,
          useStoredPassphrase: opts.useStoredPassphrase,
          savePassphrase: opts.savePassphrase
        })
        // shim 对「密码认证但没有可用密码」等前置校验失败会 resolve {ok:false,message}（不 throw）
        const connectionId = connRes && connRes.connectionId
        if (!connectionId) {
          throw new Error((connRes && connRes.message) || '连接失败：后端未返回 connectionId')
        }
        upsert(connectionId, { host: profile.host, username: profile.username, profile })
        useConnectionsStore.getState().remove(pendingId)
        if (reopenSessionId) {
          // 原窗口重开：连接就绪后直接在本窗口开会话（不经过 pendingOpen 常规流程）
          await reopenInPlace(reopenSessionId, connectionId)
        } else {
          useTabsStore.getState().addPendingOpen(connectionId)
        }
        if (opts.useStoredPassword) {
          toast('info', '已使用本机加密保存的密码（仅需输入 MFA）')
        }
      } catch (err) {
        useConnectionsStore.getState().remove(pendingId)
        toast('error', `连接失败: ${err instanceof Error ? err.message : String(err)}`)
      }
    },
    [toast, reopenInPlace]
  )

  // ---- 档案 / 快捷命令 / 高亮 / 主题 ----
  const saveProfile = useCallback(
    async (p: ConnectionProfile): Promise<boolean> => {
      try {
        const saved = await window.bastion.saveProfile(p)
        // shim 返回提交的 body（可能缺服务端回读字段）；空值字段兜底回填
        usePrefsStore.getState().upsertProfile({ ...p, ...saved })
        return true
      } catch (err) {
        toast('error', `保存档案失败: ${errText(err)}`)
        return false
      }
    },
    [toast]
  )

  /** 连接对话框「仅保存档案」：只写 profiles.jsonc，不发起连接 */
  const saveProfileOnly = useCallback(
    async (p: ConnectionProfile): Promise<boolean> => {
      const ok = await saveProfile(p)
      if (ok) {
        setShowConnect({ open: false })
        toast('success', `档案已保存：${p.name}`)
      }
      return ok
    },
    [saveProfile, toast]
  )

  const deleteProfile = useCallback(
    async (id: string) => {
      try {
        await window.bastion.deleteProfile(id)
        usePrefsStore.getState().removeProfile(id)
      } catch (err) {
        toast('error', `删除档案失败: ${err instanceof Error ? err.message : String(err)}`)
      }
    },
    [toast]
  )

  const saveQc = useCallback(
    async (cmd: Parameters<typeof window.bastion.saveQuickCommand>[0]) => {
      try {
        const saved = await window.bastion.saveQuickCommand(cmd)
        usePrefsStore.getState().upsertQuickCommand(saved)
      } catch (err) {
        toast('error', `保存快捷命令失败: ${err instanceof Error ? err.message : String(err)}`)
      }
    },
    [toast]
  )

  const deleteQc = useCallback(
    async (id: string) => {
      try {
        await window.bastion.deleteQuickCommand(id)
        usePrefsStore.getState().removeQuickCommand(id)
      } catch (err) {
        toast('error', `删除快捷命令失败: ${err instanceof Error ? err.message : String(err)}`)
      }
    },
    [toast]
  )

  const sendQc = useCallback((command: string) => {
    const id = useTabsStore.getState().activeTabId
    if (!id) return
    window.bastion.sendCommand(id, command)
  }, [])

  const saveHl = useCallback(
    async (rule: Parameters<typeof window.bastion.saveHighlightRule>[0]) => {
      try {
        const saved = await window.bastion.saveHighlightRule(rule)
        usePrefsStore.getState().upsertHighlightRule(saved)
      } catch (err) {
        toast('error', `保存高亮规则失败: ${err instanceof Error ? err.message : String(err)}`)
      }
    },
    [toast]
  )

  const deleteHl = useCallback(
    async (id: string) => {
      try {
        await window.bastion.deleteHighlightRule(id)
        usePrefsStore.getState().removeHighlightRule(id)
      } catch (err) {
        toast('error', `删除高亮规则失败: ${err instanceof Error ? err.message : String(err)}`)
      }
    },
    [toast]
  )

  const importTheme = useCallback(async () => {
    try {
      const t = await window.bastion.importTheme()
      if (t) {
        usePrefsStore.getState().setTheme(t)
        toast('success', `主题已应用：${t.name}`)
      }
    } catch (err) {
      toast('error', err instanceof Error ? err.message : String(err))
    }
  }, [toast])

  const resetTheme = useCallback(async () => {
    try {
      const t = await window.bastion.resetTheme()
      usePrefsStore.getState().setTheme(t)
      toast('success', '已恢复默认主题（白天）')
    } catch (err) {
      toast('error', err instanceof Error ? err.message : String(err))
    }
  }, [toast])

  const darkTheme = useCallback(async () => {
    try {
      const t = await window.bastion.builtinDarkTheme()
      usePrefsStore.getState().setTheme(t)
      toast('success', '已切换内置暗色主题')
    } catch (err) {
      toast('error', err instanceof Error ? err.message : String(err))
    }
  }, [toast])

  // ---- 批量连接 ----
  const autoSelectInMenu = useCallback(async (sessionId: string, host: string) => {
    await new Promise<void>((resolve) => {
      let done = false
      const off = window.bastion.onSessionData(({ sessionId: sid }) => {
        if (sid !== sessionId || done) return
        done = true
        off()
        resolve()
      })
      setTimeout(() => {
        if (!done) {
          done = true
          off()
          resolve()
        }
      }, 3000)
    })
    await new Promise<void>((r) => setTimeout(r, 800))
    window.bastion.writeSession(sessionId, `${host}\r`)
  }, [])

  const runBatch = useCallback(
    async (conn: ConnectionInfo, opts: { hosts: string[]; autoSelect: boolean; autoBroadcast: boolean }) => {
      toast('info', `批量连接：开始创建 ${opts.hosts.length} 个会话（复用已认证连接，免 MFA）`)
      let ok = 0
      let failed = 0
      let firstSessionId: string | null = null
      for (const host of opts.hosts) {
        try {
          const { sessionId } = await window.bastion.openSession({ connectionId: conn.id, cols: 100, rows: 30 })
          useTabsStore.getState().addTab(conn.id, sessionId, host)
          useSplitStore.getState().addSession(sessionId)
          if (!firstSessionId) firstSessionId = sessionId
          if (opts.autoBroadcast) {
            useBroadcastStore.getState().add(sessionId)
          }
          if (opts.autoSelect) {
            void autoSelectInMenu(sessionId, host)
          }
          ok++
          await new Promise<void>((r) => setTimeout(r, 150))
        } catch (err) {
          failed++
          toast('error', `${host} 连接失败: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      if (firstSessionId) useTabsStore.getState().setActiveTab(firstSessionId)
      if (opts.autoBroadcast && ok > 0) {
        useBroadcastStore.getState().setMaster(true)
      }
      toast(
        ok > 0 ? 'success' : 'error',
        `批量连接完成：成功 ${ok} 台，失败 ${failed} 台` +
          (opts.autoBroadcast && ok > 0 ? '；📡 广播已开启，敲一次命令即群发' : '')
      )
    },
    [toast, autoSelectInMenu]
  )

  // ---- 诊断 / 断开 ----
  const runDiagnoseFor = useCallback(
    async (connectionId: string) => {
      setDiagnoseMsg('诊断中…（尝试在同一连接上打开第二个通道）')
      try {
        const r = await window.bastion.diagnose(connectionId)
        const text = r.ok
          ? `复用诊断通过：第二通道打开成功，收到 ${r.bytesReceived} 字节数据 → 堡垒机支持单连接多会话`
          : `复用诊断未通过：${r.message}`
        setDiagnoseMsg(text)
        toast(r.ok ? 'success' : 'error', text)
      } catch (err) {
        const text = `诊断异常: ${err instanceof Error ? err.message : String(err)}`
        setDiagnoseMsg(text)
        toast('error', text)
      }
      setTimeout(() => setDiagnoseMsg(null), 10000)
    },
    [toast]
  )

  const disconnect = useCallback((connectionId: string) => {
    userClosedIds.add(connectionId)
    void window.bastion.closeConnection(connectionId)
  }, [])

  const removeCard = useCallback((connectionId: string) => {
    // 移除已断开连接的卡片时，连同其冻结标签与终端实例一起清理
    const sids = useTabsStore
      .getState()
      .tabs.filter((t) => t.connectionId === connectionId)
      .map((t) => t.sessionId)
    for (const sid of sids) {
      getTerminalManager().disposeSession(sid)
      useBroadcastStore.getState().prune(sid)
    }
    useTabsStore.getState().removeTabsOfConnection(connectionId)
    useConnectionsStore.getState().remove(connectionId)
  }, [])

  // ---- 派生 ----
  const activeTab = tabs.find((t) => t.sessionId === activeTabId) ?? null
  const reconnectingConns = connections.filter((c) => c.status === 'reconnecting')
  const titlesMap = new Map(tabs.map((t) => [t.sessionId, t.title]))
  const seqsMap = new Map(tabs.map((t) => [t.sessionId, t.seq]))
  const closedIds = new Set(tabs.filter((t) => t.closed).map((t) => t.sessionId))
  const effectiveBroadcastTargets = broadcastMaster && broadcastIds.length > 1 ? broadcastIds : []
  // 底部状态条派生数据
  const activeConn = activeTab ? (connections.find((c) => c.id === activeTab.connectionId) ?? null) : null
  const activeSize = activeTab ? (termSizes[activeTab.sessionId] ?? null) : null
  /** 当前活动会话的档案名（新建部署任务默认档案 / 性能监控条用） */
  const activeProfileName = activeConn?.profile?.name ?? null
  /** 当前活动会话是否开启只读锁 */
  const readOnlyActive = activeTabId ? !!readOnlyIds[activeTabId] : false
  const toggleReadOnly = useCallback(() => {
    const sid = useTabsStore.getState().activeTabId
    if (!sid) {
      toast('info', '当前没有活动会话')
      return
    }
    const was = !!useReadOnlyStore.getState().ids[sid]
    useReadOnlyStore.getState().toggle(sid)
    if (was) {
      toast('info', '已关闭只读锁：当前会话恢复正常键盘输入')
      // 关闭后把焦点还给终端，直接敲命令即可
      getTerminalManager().focus(sid)
    } else {
      toast('info', '已开启只读锁：当前会话的人工键盘输入被拦截（MFA / 上传 / AI 不受影响）')
    }
  }, [toast])

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="sidebar-header">
          <h1>BastionShell</h1>
          <button className="btn primary" onClick={() => setShowConnect({ open: true })}>
            ＋ 新建连接
          </button>
        </div>

        <div className="sidebar-tools">
          <button
            className="sidebar-tool-btn deploy-entry"
            title="部署任务：共享任务 / 多阶段 / 批量执行 / 进度与报告（与 VS Code 扩展共用）"
            onClick={() => setShowDeploy({ presetProfile: activeProfileName ?? undefined })}
          >
            🚀 部署
          </button>
          <button
            className="sidebar-tool-btn"
            title="最近部署报告：查看失败主机 / 重跑这台"
            onClick={() => setShowReport(true)}
          >
            📄 报告
          </button>
          <button
            className="sidebar-tool-btn"
            title="导入 ~/.ssh/config 里的 Host 为连接档案（只读解析、预览多选）"
            onClick={() => setShowSshImport(true)}
          >
            📥 导入 SSH
          </button>
          <button
            className="sidebar-tool-btn"
            title="传输历史：上传 / 下载记录（SFTP / rz / sz，与扩展共用）"
            onClick={() => setShowTransferHistory(true)}
          >
            📜 传输
          </button>
          <button className="sidebar-tool-btn" title="管理快捷命令" onClick={() => setShowQcManager(true)}>
            ⚙ 命令
          </button>
          <button className="sidebar-tool-btn" title="关键词高亮规则" onClick={() => setShowHlManager(true)}>
            🖍 高亮
          </button>
          <button className="sidebar-tool-btn" title="终端主题" onClick={() => setShowTheme(true)}>
            🎨 主题
          </button>
          <button className="sidebar-tool-btn" title="目录同步（rsync 块级增量）" onClick={() => setShowSync(true)}>
            ⇅ 同步
          </button>
          <button
            className="sidebar-tool-btn"
            title="会话组：多条会话共用一个 MCP 端点（beta）"
            onClick={() => setShowCliGroup(true)}
          >
            🗂 组
          </button>
          <button className="sidebar-tool-btn" title="AI 访问：权限与绑定（与扩展共用绑定文件）" onClick={() => void openAiAccess()}>
            🤖 AI
          </button>
          <button className="sidebar-tool-btn" title="凭据：本机存了哪些密码 / 私钥口令（与扩展共用清单）" onClick={() => setShowCredentials(true)}>
            🔑 凭据
          </button>
        </div>

        {quickCommands.length > 0 && (
          <div className="qc-column">
            {quickCommands.map((q) => (
              <button key={q.id} className="qc-column-btn" title={q.command} onClick={() => sendQc(q.command)}>
                {q.label}
              </button>
            ))}
          </div>
        )}

        <div className="section-title">连接档案</div>
        <ul className="profile-list">
          {profiles.length === 0 && <li className="muted">暂无档案，点「新建连接」创建</li>}
          {profiles.map((p) => (
            <li key={p.id} className="profile-item">
              <div className="profile-main" onClick={() => setShowConnect({ open: true, preset: p })} title="点击连接 / 编辑档案（含代理、SSH agent）">
                <div className="profile-name">
                  {p.name}
                  {p.hasStoredPassword && <span title="已在本机加密保存密码"> 🔒</span>}
                  {p.proxy && (
                    <span
                      className="profile-proxy"
                      title={`本地代理：${p.proxy === 'direct' ? '强制直连（忽略全局代理）' : p.proxy} · 点击档案可编辑`}
                    >
                      {' '}
                      🌐
                    </span>
                  )}
                </div>
                <div className="profile-sub">
                  {p.username}@{p.host}:{p.port}
                </div>
              </div>
              <button
                className="icon-btn"
                title="用 CLI 宿主打开（网页终端，beta）"
                onClick={() => {
                  setCliShellUrl(null)
                  // 密码认证（或存过密码）的档案先弹密码框：GUI 起的 CLI 没有控制台，问不了密码
                  const needsPw = (p.authMethod ?? 'password') === 'password' || p.hasStoredPassword
                  if (needsPw) setCliPwProfile(p.name)
                  else setCliShellProfiles([p.name])
                }}
              >
                ⚡
              </button>
              <button className="icon-btn" title="删除档案" onClick={() => void deleteProfile(p.id)}>
                ✕
              </button>
            </li>
          ))}
        </ul>

        <div className="section-title">连接</div>
        <ul className="connection-list">
          {connections.length === 0 && <li className="muted">暂无连接</li>}
          {connections.map((c) => (
            <li key={c.id} className="connection-item">
              <span className={`dot ${c.status}`} />
              <div className="connection-main">
                <div className="connection-name">
                  {c.profile?.name ?? `${c.username}@${c.host}`}
                  {c.status === 'connected' && (
                    <span className="muted"> · {tabs.filter((t) => t.connectionId === c.id).length} 个会话</span>
                  )}
                </div>
                {c.profile?.name && c.host ? <div className="profile-sub">{c.username}@{c.host}</div> : null}
                <div className="connection-status-text">
                  {statusText(c.status)}
                  {c.status === 'reconnecting' && c.attempt ? `（第 ${c.attempt} 次）` : ''}
                </div>
                <div className="connection-actions">
                  {c.status === 'connected' && (
                    <>
                      <button className="mini-btn" onClick={() => void openSessionFor(c)}>
                        新会话
                      </button>
                      <button className="mini-btn" title="批量连接：粘贴 IP 列表，一次性开多个会话" onClick={() => setBatchTarget(c)}>
                        批量
                      </button>
                      <button
                        className="mini-btn"
                        title="部署任务：打开共享部署任务页（该连接档案作为新建任务的默认档案）"
                        onClick={() => setShowDeploy({ presetProfile: c.profile?.name })}
                      >
                        部署
                      </button>
                      <button className="mini-btn" onClick={() => void runDiagnoseFor(c.id)}>
                        诊断
                      </button>
                      <button
                        className="mini-btn"
                        title="端口转发：把服务器上的服务代理到本地"
                        onClick={() => setShowPorts({ connectionId: c.id, profileId: c.profile?.id ?? '' })}
                      >
                        端口
                      </button>
                      <button className="mini-btn danger" onClick={() => disconnect(c.id)}>
                        断开
                      </button>
                    </>
                  )}
                  {c.status === 'reconnecting' && (
                    <button className="mini-btn danger" onClick={() => disconnect(c.id)}>
                      取消自动重连
                    </button>
                  )}
                  {c.status === 'closed' && (
                    <>
                      {c.profile && (
                        <button className="mini-btn" onClick={() => setShowConnect({ open: true, preset: c.profile })}>
                          重连
                        </button>
                      )}
                      <button className="mini-btn danger" onClick={() => removeCard(c.id)}>
                        移除
                      </button>
                    </>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      </aside>

      <main className="workspace">
        <div className="statusbar">
          <span className="statusbar-left">
            <details className="split-dd">
              <summary className="mini-btn" title="分屏布局：一键重排或合并">
                {tree.kind === 'tree' ? `⊞ 分屏 · ${collectGroupIds(tree).length} 组` : '⊞ 分屏'}
              </summary>
              <div
                className="split-dd-menu"
                onClick={(e) => {
                  if ((e.target as HTMLElement).tagName === 'BUTTON') {
                    ;(e.currentTarget.parentElement as HTMLDetailsElement | null)?.removeAttribute('open')
                  }
                }}
              >
                <button onClick={() => useSplitStore.getState().splitToGrid(1, 2)}>左右 2 分屏</button>
                <button onClick={() => useSplitStore.getState().splitToGrid(2, 1)}>上下 2 分屏</button>
                <button onClick={() => useSplitStore.getState().splitToGrid(2, 2)}>4 分屏（田字）</button>
                {tree.kind === 'tree' && (
                  <button className="danger" onClick={() => useSplitStore.getState().mergeAll()}>
                    合并为单屏
                  </button>
                )}
              </div>
            </details>
            <button
              className="mini-btn"
              title="界面白天/夜间模式切换"
              onClick={() => setUiTheme((v) => (v === 'light' ? 'dark' : 'light'))}
            >
              {uiTheme === 'light' ? '🌙 夜间' : '☀️ 白天'}
            </button>
            <button
              className={`mini-btn bcast-master ${broadcastMaster ? 'on' : ''}`}
              title="广播总开关：打开时输入发往所有标记了 📡 的会话"
              onClick={() => useBroadcastStore.getState().toggleMaster()}
            >
              📡 广播 {broadcastMaster ? '开' : '关'}
            </button>
            {activeTabId && (
              <button
                className={`mini-btn readonly-toggle ${readOnlyActive ? 'on' : ''}`}
                title={
                  readOnlyActive
                    ? '当前会话只读锁已开启：人工键盘输入被拦截（MFA / 上传 / AI 不受影响）；再点关闭'
                    : '只读锁：开启后拦截当前会话的人工键盘输入（键盘 / 粘贴 / 群发）；MFA、上传、AI 不受影响'
                }
                onClick={toggleReadOnly}
              >
                {readOnlyActive ? '🔒 只读 开' : '🔓 只读 关'}
              </button>
            )}
            <button
              className="mini-btn"
              title="强制刷新所有终端尺寸（分屏后若画面被压缩/错位，点此恢复）"
              onClick={() => getTerminalManager().fitAll()}
            >
              ⟳ 刷新
            </button>
            {broadcastMaster && (
              <>
                <span className="bcast-count">子集 {broadcastIds.length} 台</span>
                <button className="mini-btn" onClick={() => useBroadcastStore.getState().selectAll(tabs.map((t) => t.sessionId))}>
                  全选
                </button>
                <button className="mini-btn" onClick={() => useBroadcastStore.getState().clear()}>
                  清空
                </button>
              </>
            )}
          </span>
          <span className="statusbar-main">
            {reconnectingConns.length > 0 ? (
              <span className="reconnect-banner">
                {reconnectingConns
                  .map((c) => `${c.username}@${c.host} 掉线，正在自动重连${c.attempt ? `（第 ${c.attempt} 次）` : '…'}`)
                  .join('　')}
                <button className="mini-btn danger" onClick={() => reconnectingConns.forEach((c) => disconnect(c.id))}>
                  取消自动重连
                </button>
              </span>
            ) : diagnoseMsg ? (
              <span className="diagnose">{diagnoseMsg}</span>
            ) : (
              <span className="muted">
                分屏 = 编辑组：新会话落在聚焦组；拖组内标签到边缘劈新组、到别的组=移入；组空自动收起。
              </span>
            )}
          </span>
        </div>

        <MonitorBar
          enabled={!!activeTab && !activeTab.closed && cliShellProfiles === null}
          profileName={activeTab ? activeProfileName : null}
        />

        <div className="terminals">
          <SplitPane
            node={tree}
            groups={groups}
            titles={titlesMap}
            seqs={seqsMap}
            closedIds={closedIds}
            activeSessionId={activeTabId}
            focusedGroupId={focusedGroupId}
            broadcastIds={broadcastIds}
            broadcastTargets={effectiveBroadcastTargets}
            highlightRules={highlightRules}
            theme={theme}
            onFocusGroup={(gid) => useSplitStore.getState().focusGroup(gid)}
            onActivate={(gid, sid) => useSplitStore.getState().activateSession(gid, sid)}
            onCloseTab={(sid) => {
              getTerminalManager().disposeSession(sid)
              useTabsStore.getState().closeTab(sid)
            }}
            onToggleBroadcast={(sid) => useBroadcastStore.getState().toggle(sid)}
            onReorder={(gid, sid, idx) => useSplitStore.getState().reorderTabs(gid, sid, idx)}
            onMoveSession={(sid, gid) => useSplitStore.getState().moveSessionTo(sid, gid)}
            onSplitSession={(gid, side, sid) => useSplitStore.getState().splitWithSession(gid, side, sid)}
            onSplitTab={(side, sid) => {
              const g = findGroupOfSession(groups, sid)
              if (g) useSplitStore.getState().splitWithSession(g, side, sid)
            }}
            onReopen={requestReopen}
            onResize={(treeId, ratio) => useSplitStore.getState().resize(treeId, ratio)}
          />
          {tabs.length === 0 && (
            <div className="empty-state">
              <div>还没有会话</div>
              <p>
                在左侧「新建连接」填好堡垒机地址，输入密码 + MFA 完成认证；
                之后新建/复制/批量会话将直接复用这条已认证连接，不再要求 MFA。
              </p>
            </div>
          )}
        </div>

        <BroadcastBar visible={broadcastMaster} targets={broadcastIds} />

        <footer className="statusbar-bottom">
          <span className="sb-left">
            {activeTab ? (
              <>
                <span className="tab-seq">#{activeTab.seq}</span>
                <span className="sb-title" title={activeTab.title}>
                  {activeTab.title}
                </span>
                {readOnlyActive && (
                  <span className="sb-readonly" title="只读锁已开启：人工键盘输入被拦截">
                    🔒 只读
                  </span>
                )}
                {activeTab.closed && <span className="sb-closed">⛔ 已断开 · 画面冻结</span>}
              </>
            ) : (
              <span className="muted">无会话</span>
            )}
          </span>
          <span className="sb-right">
            {broadcastMaster && <span>📡 广播 {broadcastIds.length} 台</span>}
            {activeConn && <span>{statusText(activeConn.status)}</span>}
            {activeSize && (
              <span title="当前终端字符尺寸（行×列）">终端 {activeSize.rows}×{activeSize.cols}</span>
            )}
            <button
              className="sb-upload-toggle"
              title={`拖拽上传方式：${OVERWRITE_HINT[uploadOverwrite]}（点击切换）`}
              onClick={() => useUploadStore.getState().cycleOverwrite()}
            >
              ⬆ 上传：{OVERWRITE_LABEL[uploadOverwrite]}
            </button>
            <span title="打开的会话标签总数">{tabs.length} 个会话</span>
          </span>
        </footer>
      </main>

      {showConnect.open && (
        <ConnectDialog
          preset={showConnect.preset}
          onCancel={() => {
            // 取消连接弹窗时必须清掉"原窗口重开"标记，否则下次新建连接会被误当成重开，夺舍老窗口
            reopenForRef.current = null
            setShowConnect({ open: false })
          }}
          onConnect={(p, opts) => {
            setShowConnect({ open: false })
            if (opts.save) void saveProfile(p)
            const reopenFor = reopenForRef.current
            reopenForRef.current = null
            void connect(p, opts, reopenFor)
          }}
          onSaveProfile={saveProfileOnly}
        />
      )}

      {authPrompt && <AuthPromptDialog prompt={authPrompt} onSubmit={submitAuth} onCancel={cancelAuth} />}

      {showCredentials && <CredentialDialog onClose={() => setShowCredentials(false)} />}

      {showAiAccess && aiAccess && (
        <AiAccessDialog
          data={aiAccess}
          onClose={() => setShowAiAccess(false)}
          onRefresh={async () => {
            try {
              setAiAccess(await window.bastion.getAiAccess())
            } catch {
              /* 后端没起来：保留旧数据 */
            }
          }}
        />
      )}

      {showQcManager && (
        <QuickCommandsDialog
          commands={quickCommands}
          onSave={saveQc}
          onDelete={deleteQc}
          onClose={() => setShowQcManager(false)}
        />
      )}

      {showHlManager && (
        <HighlightRulesDialog
          rules={highlightRules}
          onSave={saveHl}
          onDelete={deleteHl}
          onClose={() => setShowHlManager(false)}
        />
      )}

      {showTheme && (
        <ThemeDialog
          theme={theme}
          onImport={() => void importTheme()}
          onReset={() => void resetTheme()}
          onDark={() => void darkTheme()}
          onClose={() => setShowTheme(false)}
        />
      )}

      {showSync && activeTab && (
        <SyncDialog
          sessionId={activeTab.sessionId}
          onClose={() => setShowSync(false)}
          onDone={(ok, message) => toast(ok ? 'success' : 'error', message)}
        />
      )}

      {showPorts && (
        <PortsPanel
          profileId={showPorts.profileId}
          connectionId={showPorts.connectionId}
          onClose={() => setShowPorts(null)}
        />
      )}

      {showSshImport && (
        <SshConfigImportDialog
          profiles={profiles}
          onClose={() => setShowSshImport(false)}
          onToast={toast}
        />
      )}

      {showTransferHistory && (
        <TransferHistoryDialog onClose={() => setShowTransferHistory(false)} onToast={toast} />
      )}

      {showDeploy && (
        <DeployPage
          profiles={profiles}
          presetProfile={showDeploy.presetProfile}
          onClose={() => setShowDeploy(null)}
          onOpenReport={() => setShowReport(true)}
          onToast={toast}
          refreshTick={deployRefreshTick}
        />
      )}

      {showReport && (
        <DeployReportDialog
          onClose={() => {
            setShowReport(false)
            // 报告关闭后让部署页刷新列表/最近报告（重跑可能更新了报告与运行状态）
            setDeployRefreshTick((t) => t + 1)
          }}
          onToast={toast}
          onReportUpdated={() => setDeployRefreshTick((t) => t + 1)}
        />
      )}

      {batchTarget && (
        <BatchConnectDialog
          hostLabel={`${batchTarget.username}@${batchTarget.host}`}
          onCancel={() => setBatchTarget(null)}
          onStart={(opts) => {
            setBatchTarget(null)
            void runBatch(batchTarget, opts)
          }}
        />
      )}

      {transfers.length > 0 && (
        <div className="transfer-panel">
          {transfers.map((t) => {
            const pct = t.total > 0 ? Math.min(100, Math.round((t.sent / t.total) * 100)) : null
            return (
              <div key={t.id} className="transfer-item">
                <div className="transfer-head">
                  <span className="transfer-name" title={t.name}>
                    {t.direction === 'send' ? '⬆' : '⬇'} {t.name}
                  </span>
                  <button
                    className="mini-btn danger"
                    title="取消传输"
                    onClick={() => window.bastion.cancelTransfer(t.sessionId)}
                  >
                    取消
                  </button>
                </div>
                <div className="transfer-bar">
                  <div className="transfer-fill" style={{ width: `${pct ?? 100}%` }} />
                </div>
                <div className="transfer-stats">
                  {pct !== null ? `${pct}% · ${t.sent} / ${t.total} B` : '传输中…'}
                </div>
              </div>
            )
          })}
        </div>
      )}

      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.text}
          </div>
        ))}
      </div>

      {cliShellProfiles ? (
        <CliShellView
          profiles={cliShellProfiles}
          directUrl={cliShellUrl ?? undefined}
          onClose={() => {
            setCliShellProfiles(null)
            setCliShellUrl(null)
          }}
        />
      ) : null}
      {cliPwProfile ? (
        <CliPasswordDialog
          profile={cliPwProfile}
          onClose={() => setCliPwProfile(null)}
          onStart={(password) => {
            const name = cliPwProfile
            setCliPwProfile(null)
            void fetch('http://127.0.0.1:18090/api/shell/cli/start', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ profiles: [{ name, password }] })
            })
              .then((r) => r.json() as Promise<{ url?: string; error?: string }>)
              .then((j) => {
                if (j.url) {
                  setCliShellUrl(j.url)
                  setCliShellProfiles([name])
                } else {
                  toast('error', `启动失败：${j.error ?? '未知原因'}`)
                }
              })
              .catch((e: unknown) => toast('error', `启动失败：${errText(e)}`))
          }}
        />
      ) : null}
      {showCliGroup ? (
        <CliGroupDialog
          profiles={profiles}
          onClose={() => setShowCliGroup(false)}
          onStart={(picked) => {
            setShowCliGroup(false)
            // 密码经 POST 交给 Go（再由 Go 走 stdin 给 CLI 子进程），拿到 termUrl 后直接装进 iframe
            void fetch('http://127.0.0.1:18090/api/shell/cli/start', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ profiles: picked })
            })
              .then((r) => r.json() as Promise<{ url?: string; error?: string }>)
              .then((j) => {
                if (j.url) {
                  setCliShellUrl(j.url)
                  setCliShellProfiles(picked.map((p) => p.name))
                } else {
                  toast('error', `会话组启动失败：${j.error ?? '未知原因'}`)
                }
              })
              .catch((e: unknown) => toast('error', `会话组启动失败：${errText(e)}`))
          }}
        />
      ) : null}
    </div>
  )
}
