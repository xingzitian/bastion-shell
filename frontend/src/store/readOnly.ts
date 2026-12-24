import { create } from 'zustand'

/**
 * 会话只读锁（按会话保存；内存态，应用重启即清）。
 *
 * 语义（与扩展一致）：只拦**人工键盘输入** —— 终端键盘/粘贴、群发输入栏、广播子集目标；
 * MFA 输入、文件上传、AI 命令（sendCommand）等程序化写入不受影响。
 */
interface ReadOnlyState {
  /** sessionId -> true = 该会话的键盘输入被锁定 */
  ids: Record<string, boolean>
  toggle: (sessionId: string) => void
  set: (sessionId: string, on: boolean) => void
  clear: (sessionId: string) => void
  /** 原窗口重开：旧会话的只读状态跟到新会话 */
  rebind: (oldSessionId: string, newSessionId: string) => void
  /** 清掉已不存在的会话（标签删除/连接移除时） */
  prune: (valid: Iterable<string>) => void
}

export const useReadOnlyStore = create<ReadOnlyState>()((set) => ({
  ids: {},
  toggle: (sessionId) =>
    set((s) => {
      const next = { ...s.ids }
      if (next[sessionId]) delete next[sessionId]
      else next[sessionId] = true
      return { ids: next }
    }),
  set: (sessionId, on) =>
    set((s) => {
      if (!!s.ids[sessionId] === on) return s
      const next = { ...s.ids }
      if (on) next[sessionId] = true
      else delete next[sessionId]
      return { ids: next }
    }),
  clear: (sessionId) =>
    set((s) => {
      if (!s.ids[sessionId]) return s
      const next = { ...s.ids }
      delete next[sessionId]
      return { ids: next }
    }),
  rebind: (oldSessionId, newSessionId) =>
    set((s) => {
      if (!s.ids[oldSessionId]) return s
      const next = { ...s.ids }
      delete next[oldSessionId]
      next[newSessionId] = true
      return { ids: next }
    }),
  prune: (valid) =>
    set((s) => {
      const keep = new Set<string>(valid)
      let changed = false
      const next: Record<string, boolean> = {}
      for (const k of Object.keys(s.ids)) {
        if (keep.has(k)) next[k] = s.ids[k]
        else changed = true
      }
      return changed ? { ids: next } : s
    })
}))

/** 非 React 路径用（terminalManager 的输入拦截等） */
export function isSessionReadOnly(sessionId: string | null | undefined): boolean {
  if (!sessionId) return false
  return !!useReadOnlyStore.getState().ids[sessionId]
}
