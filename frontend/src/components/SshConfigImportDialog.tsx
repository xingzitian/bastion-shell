import { useCallback, useEffect, useState } from 'react'
import type { ConnectionProfile, SshConfigCandidatesResult, SshConfigSkipped } from '../shared/types'
import { callBastion, errText } from '../lib/bastion'
import { usePrefsStore } from '../store/prefs'

interface Props {
  profiles: ConnectionProfile[]
  onClose: () => void
  onToast: (kind: 'info' | 'error' | 'success', text: string) => void
}

/** 规范化后的候选（T2 的 `/api/ssh-config/candidates` 返回扁平对象） */
interface Cand {
  name: string
  host: string
  port: number
  username: string
  authMethod: 'password' | 'key'
  privateKeyPath?: string
  aliases: string[]
  notes: string[]
  existing: boolean
  skip?: { reason?: string; detail?: string }
}

interface ImportResult {
  total: number
  added: string[]
  overwritten: string[]
  skipped: Array<{ name: string; reason: string }>
  failed: Array<{ name: string; reason: string }>
}

const DEFAULT_PATH = '~/.ssh/config'

function asStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  return v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim())
}

function authSummary(c: Cand): string {
  if (c.authMethod === 'key') {
    return c.privateKeyPath ? `私钥 ${c.privateKeyPath}` : '系统 SSH agent'
  }
  return '密码（连接时输入）'
}

/** 把后端候选（扁平；也兼容嵌套 profile 的旧/别种形状）归一成 Cand */
function normalizeCandidate(raw: unknown, existingNames: Set<string>): Cand | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const nested = r.profile && typeof r.profile === 'object' ? (r.profile as Record<string, unknown>) : null
  const pick = (k: string): unknown => (r[k] !== undefined ? r[k] : nested ? nested[k] : undefined)
  const name = String(pick('name') ?? '').trim()
  if (!name) return null
  const host = String(pick('host') ?? '').trim()
  const username = String(pick('username') ?? '').trim()
  const rawPort = Number(pick('port') ?? 22)
  const port = Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535 ? rawPort : 22
  const authMethod: 'password' | 'key' = String(pick('authMethod') ?? '') === 'key' ? 'key' : 'password'
  const keyRaw = String(pick('privateKeyPath') ?? '').trim()
  const existingFlag = r.existing
  const existing = typeof existingFlag === 'boolean' ? existingFlag : existingNames.has(name.toLowerCase())
  const skipRaw = r.skip && typeof r.skip === 'object' ? (r.skip as { reason?: unknown; detail?: unknown }) : null
  return {
    name,
    host,
    port,
    username,
    authMethod,
    ...(keyRaw ? { privateKeyPath: keyRaw } : {}),
    aliases: asStringArray(pick('aliases')),
    notes: asStringArray(pick('notes')),
    existing,
    ...(skipRaw ? { skip: { reason: String(skipRaw.reason ?? ''), detail: String(skipRaw.detail ?? '') } } : {})
  }
}

function skipReasonText(s: SshConfigSkipped): { name: string; text: string } {
  const name = String(s.name ?? s.alias ?? '').trim() || '（未命名 Host）'
  const reason = String(s.reason ?? '').trim()
  const detail = String(s.detail ?? '').trim()
  const label =
    reason === 'proxy'
      ? 'ProxyJump / ProxyCommand 暂不支持'
      : reason === 'wildcard'
        ? '通配符 Host 不支持'
        : reason === 'duplicate'
          ? '重复的 Host'
          : reason || '已跳过'
  return { name, text: detail || label }
}

/**
 * 从 `~/.ssh/config` 导入连接档案（只读解析 → 预览多选 → 逐个写入共享 profiles.jsonc）。
 *
 *  - 候选列表：name / username@host:port / 认证方式 / 别名 / 说明；同名已存在默认不勾并标「已存在」；
 *  - 「覆盖同名档案」勾选后才会覆盖；不勾选时同名项跳过并在结果里列出；
 *  - skipped（ProxyJump/ProxyCommand/通配符/重复）单独列出原因；
 *  - 写入走 `window.bastion.saveProfile`（Go `POST /api/profiles`，无批量路由，逐个写）+ 刷新档案列表；
 *  - 导入的新档案一律 `mode:'direct'`；覆盖同名时**不带 proxy 键**以保留原代理（T4 约定）。
 */
export function SshConfigImportDialog({ profiles, onClose, onToast }: Props) {
  const [pathInput, setPathInput] = useState(DEFAULT_PATH)
  const [loading, setLoading] = useState(false)
  const [loadedPath, setLoadedPath] = useState('')
  const [candidates, setCandidates] = useState<Cand[]>([])
  const [skipped, setSkipped] = useState<SshConfigSkipped[]>([])
  const [warnings, setWarnings] = useState<string[]>([])
  const [existingNames, setExistingNames] = useState<string[]>([])
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [overwrite, setOverwrite] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const [result, setResult] = useState<ImportResult | null>(null)

  const applyResult = useCallback(
    (res: SshConfigCandidatesResult | null | undefined, fallbackExisting: string[]) => {
      const existingSet = new Set<string>(
        (res?.existingNames && res.existingNames.length > 0 ? res.existingNames : fallbackExisting).map((n) =>
          String(n).toLowerCase()
        )
      )
      // 候选里带 skip 的（若后端混在 candidates 里）移到 skipped
      const inlineSkipped: SshConfigSkipped[] = []
      const cands: Cand[] = []
      for (const raw of res?.candidates ?? []) {
        const c = normalizeCandidate(raw, existingSet)
        if (!c) continue
        if (c.skip) {
          inlineSkipped.push({ name: c.name, alias: c.name, reason: c.skip.reason || 'skip', detail: c.skip.detail || '' })
          continue
        }
        cands.push(c)
      }
      const allSkipped = [...(res?.skipped ?? []), ...inlineSkipped]
      setCandidates(cands)
      setSkipped(allSkipped)
      setWarnings(asStringArray(res?.warnings))
      setExistingNames(asStringArray(res?.existingNames))
      setLoadedPath(String(res?.path ?? '').trim() || pathInput.trim() || DEFAULT_PATH)
      // 同名已存在默认不勾；其余默认勾选
      const next = new Set<number>()
      cands.forEach((c, i) => {
        if (!c.existing) next.add(i)
      })
      setSelected(next)
      setOverwrite(false)
      setResult(null)
    },
    [pathInput]
  )

  const load = useCallback(
    async (rawPath?: string) => {
      const p = (rawPath ?? pathInput).trim() || DEFAULT_PATH
      setLoading(true)
      setErr(null)
      setResult(null)
      try {
        const res = await callBastion('sshConfigCandidates', (api) => api.sshConfigCandidates(p))
        if (!res || res.ok === false) {
          setCandidates([])
          setSkipped(res?.skipped ?? [])
          setWarnings(asStringArray(res?.warnings))
          setExistingNames(asStringArray(res?.existingNames))
          setSelected(new Set())
          setErr((res && res.error) || '读取 SSH config 失败')
          if (res?.path) setLoadedPath(String(res.path))
          return
        }
        applyResult(res, profiles.map((x) => x.name))
      } catch (e) {
        setCandidates([])
        setSkipped([])
        setSelected(new Set())
        setErr(errText(e))
      } finally {
        setLoading(false)
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pathInput, applyResult, profiles]
  )

  useEffect(() => {
    void load(DEFAULT_PATH)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const toggle = (i: number): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(i)) next.delete(i)
      else next.add(i)
      return next
    })
    setResult(null)
  }

  const browse = async (): Promise<void> => {
    try {
      const paths = await window.bastion.pickFiles()
      if (paths && paths.length > 0) {
        setPathInput(paths[0])
        void load(paths[0])
      }
    } catch (e) {
      setErr(`选择文件失败：${errText(e)}`)
    }
  }

  const chosen = candidates.filter((_, i) => selected.has(i))
  const conflictCount = chosen.filter((c) => c.existing).length
  const willSkipConflict = overwrite ? 0 : conflictCount

  const doImport = async (): Promise<void> => {
    if (chosen.length === 0) {
      onToast('error', '请先勾选要导入的档案')
      return
    }
    setImporting(true)
    setErr(null)
    setResult(null)
    const added: string[] = []
    const overwritten: string[] = []
    const skippedList: Array<{ name: string; reason: string }> = []
    const failed: Array<{ name: string; reason: string }> = []
    // 以最新的档案列表判断同名（导入过程中可能变了；App 传进来的 profiles 是当前快照）
    let currentProfiles: ConnectionProfile[] = profiles
    try {
      const fresh = await window.bastion.listProfiles()
      if (Array.isArray(fresh)) currentProfiles = fresh
    } catch {
      /* 拿不到最新就用快照 */
    }
    for (const c of chosen) {
      const existingProfile = currentProfiles.find((p) => String(p.name).toLowerCase() === c.name.toLowerCase())
      const conflict = !!existingProfile || c.existing
      if (conflict && !overwrite) {
        skippedList.push({ name: c.name, reason: '同名档案已存在（未勾选覆盖）' })
        continue
      }
      const profile: ConnectionProfile = {
        id: existingProfile?.id ?? c.name,
        name: c.name,
        host: c.host,
        port: c.port,
        username: c.username,
        authMethod: c.authMethod,
        mode: 'direct',
        // 覆盖同名且候选无 proxy：不带 proxy 键 → T4 的保存接口保留原代理；新档案显式空串
        ...(existingProfile ? {} : { proxy: '' }),
        ...(c.authMethod === 'key' && c.privateKeyPath ? { privateKeyPath: c.privateKeyPath } : {})
      }
      try {
        await window.bastion.saveProfile(profile)
        if (existingProfile || c.existing) overwritten.push(c.name)
        else added.push(c.name)
      } catch (e) {
        failed.push({ name: c.name, reason: errText(e) })
      }
    }
    // 刷新档案列表（侧栏/部署页等共享 store）
    try {
      const list = await window.bastion.listProfiles()
      if (Array.isArray(list)) usePrefsStore.getState().setProfiles(list)
    } catch {
      /* ignore：下次刷新会补上 */
    }
    const res: ImportResult = { total: chosen.length, added, overwritten, skipped: skippedList, failed }
    setResult(res)
    setImporting(false)
    const okCount = added.length + overwritten.length
    const extra: string[] = []
    if (skippedList.length > 0) extra.push(`跳过 ${skippedList.length}`)
    if (failed.length > 0) extra.push(`失败 ${failed.length}`)
    const detail = extra.length > 0 ? `（${extra.join('，')}）` : ''
    if (okCount > 0) {
      onToast(failed.length > 0 || skippedList.length > 0 ? 'info' : 'success',
        `SSH config 导入完成：新增 ${added.length}，覆盖 ${overwritten.length}${detail}`)
    } else {
      onToast('error', `SSH config 导入未成功：${extra.join('，') || '没有写入任何档案'}`)
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal ssh-import-modal" onClick={(e) => e.stopPropagation()}>
        <h2>📥 从 ~/.ssh/config 导入连接档案</h2>

        <div className="field">
          <label className="field-label">SSH 配置文件路径（默认 ~/.ssh/config，支持 ~ 开头；只读解析，不改原文件）</label>
          <div className="row" style={{ gap: 8 }}>
            <input
              type="text"
              value={pathInput}
              placeholder={DEFAULT_PATH}
              onChange={(e) => setPathInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void load()
                }
              }}
            />
            <button type="button" className="btn" style={{ flex: '0 0 auto' }} onClick={() => void browse()} disabled={loading}>
              浏览…
            </button>
            <button
              type="button"
              className="btn"
              style={{ flex: '0 0 auto' }}
              onClick={() => void load()}
              disabled={loading}
            >
              {loading ? '读取中…' : '读取'}
            </button>
          </div>
        </div>

        {err && (
          <div className="ssh-error-box">
            <div className="error">读取失败：{err}</div>
            <div className="muted" style={{ fontSize: 12 }}>
              确认路径存在（默认 <code>~/.ssh/config</code>）；改好路径后点「读取」重试。
            </div>
          </div>
        )}

        {!err && loading && candidates.length === 0 && <div className="muted">正在解析 SSH config…</div>}

        {!err && (candidates.length > 0 || skipped.length > 0 || warnings.length > 0) && (
          <>
            <div className="ssh-summary">
              已解析 <code>{loadedPath || pathInput}</code>：可导入 <b>{candidates.length}</b> 个，跳过 <b>{skipped.length}</b> 个
              {existingNames.length > 0 && (
                <span className="muted"> · 现有档案 {existingNames.length} 个</span>
              )}
            </div>

            {warnings.length > 0 && (
              <ul className="ssh-warn-list">
                {warnings.map((w, i) => (
                  <li key={i}>⚠️ {w}</li>
                ))}
              </ul>
            )}

            {candidates.length === 0 && skipped.length === 0 && (
              <div className="muted">这个 SSH config 里没有可导入的 Host（全是通配符 / 别名？）。</div>
            )}

            {candidates.length > 0 && (
              <div className="ssh-cand-list">
                {candidates.map((c, i) => (
                  <label key={`${c.name}-${i}`} className={`ssh-cand-row ${c.existing ? 'exists' : ''}`}>
                    <input
                      type="checkbox"
                      checked={selected.has(i)}
                      onChange={() => toggle(i)}
                    />
                    <div className="ssh-cand-main">
                      <div className="ssh-cand-head">
                        <span className="ssh-cand-name">{c.name}</span>
                        {c.existing && <span className="ssh-badge exists" title="当前档案里已有同名档案">已存在</span>}
                        {c.aliases.length > 0 && <span className="muted">别名：{c.aliases.join('、')}</span>}
                      </div>
                      <div className="ssh-cand-sub">
                        {c.username || '（未指定用户）'}@{c.host || '（未指定主机）'}:{c.port}
                        <span className="ssh-sep">·</span>
                        {authSummary(c)}
                        {c.existing && !overwrite && <span className="ssh-warn-text"> · 同名将跳过</span>}
                      </div>
                      {c.notes.length > 0 && (
                        <div className="ssh-cand-notes">{c.notes.join(' · ')}</div>
                      )}
                    </div>
                  </label>
                ))}
              </div>
            )}

            {candidates.length > 0 && (
              <div className="ssh-overwrite-row">
                <label className="checkbox-field">
                  <input
                    type="checkbox"
                    checked={overwrite}
                    onChange={(e) => {
                      setOverwrite(e.target.checked)
                      setResult(null)
                    }}
                  />
                  覆盖同名档案（勾选后：同名项会覆盖现有档案的主机/账号/认证方式；不勾选则跳过同名项）
                </label>
                {conflictCount > 0 && (
                  <span className={`ssh-conflict-hint ${willSkipConflict > 0 ? 'warn' : ''}`}>
                    已选 {chosen.length} 个中有 {conflictCount} 个同名：
                    {willSkipConflict > 0 ? `不覆盖 → ${willSkipConflict} 个将跳过` : '将覆盖同名档案'}
                  </span>
                )}
              </div>
            )}

            {skipped.length > 0 && (
              <div className="ssh-skipped">
                <div className="ssh-skipped-title">未导入（{skipped.length}）</div>
                <ul className="ssh-skipped-list">
                  {skipped.map((s, i) => {
                    const t = skipReasonText(s)
                    return (
                      <li key={i}>
                        <b>{t.name}</b>：{t.text}
                        {s.reason && <span className="muted">（{s.reason}）</span>}
                      </li>
                    )
                  })}
                </ul>
              </div>
            )}
          </>
        )}

        {result && (
          <div className="ssh-result">
            <div className="ssh-result-head">
              导入结果：新增 {result.added.length} · 覆盖 {result.overwritten.length} · 跳过 {result.skipped.length} · 失败{' '}
              {result.failed.length}
            </div>
            {result.added.length > 0 && (
              <div className="ssh-result-line ok">＋ 新增：{result.added.join('、')}</div>
            )}
            {result.overwritten.length > 0 && (
              <div className="ssh-result-line ok">～ 覆盖：{result.overwritten.join('、')}</div>
            )}
            {result.skipped.map((s, i) => (
              <div key={`s-${i}`} className="ssh-result-line warn">
                － 跳过 {s.name}：{s.reason}
              </div>
            ))}
            {result.failed.map((f, i) => (
              <div key={`f-${i}`} className="ssh-result-line bad">
                ✗ 失败 {f.name}：{f.reason}
              </div>
            ))}
          </div>
        )}

        <div className="modal-actions">
          <span className="muted" style={{ flex: 1, fontSize: 11 }}>
            只读解析 ~/.ssh/config；不复制私钥、不写回原文件；写入共享 profiles.jsonc。
          </span>
          <button type="button" className="btn" onClick={onClose}>
            关闭
          </button>
          {candidates.length > 0 && (
            <button
              type="button"
              className="btn primary"
              disabled={importing || chosen.length === 0}
              onClick={() => void doImport()}
            >
              {importing
                ? '导入中…'
                : `导入选中（${chosen.length}）${conflictCount > 0 ? (overwrite ? ` · 覆盖 ${conflictCount}` : ` · 跳过同名 ${conflictCount}`) : ''}`}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
