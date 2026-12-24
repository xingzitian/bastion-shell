import { useState } from 'react'
import type { ConnectionProfile } from '../shared/types'

export interface ConnectDialogResult {
  password: string | undefined
  save: boolean
  autoReconnect: boolean
  /** 密码留空且勾选保存 → 使用本机已加密保存的密码 */
  useStoredPassword: boolean
  /** true=保存密码；false=清除已存密码；undefined=不动 */
  savePassword: boolean | undefined
  authMethod: 'password' | 'key'
  privateKeyPath?: string
  passphrase?: string
  useStoredPassphrase: boolean
  savePassphrase: boolean | undefined
}

interface Props {
  preset?: ConnectionProfile
  onCancel: () => void
  onConnect: (profile: ConnectionProfile, opts: ConnectDialogResult) => void
  /** 仅保存档案（不连接）——档案编辑/新建时由 App 传；保存成功由 App 负责刷新列表/关闭弹窗 */
  onSaveProfile?: (profile: ConnectionProfile) => void | Promise<boolean | void>
}

/**
 * 连接 / 编辑档案对话框：
 *  - 新建连接：填主机/账号/认证方式；勾选「保存为连接档案」时连接前会写入共享 profiles.jsonc；
 *  - 编辑已有档案（点侧栏档案进来）：改完可「仅保存档案」不连接，或直接连接（连接前按勾选保存）；
 *  - 0.4.23+：支持档案级「本地 SSH 代理」（socks5/http/direct/空=跟随全局）；
 *    key 认证允许私钥路径留空 = 走系统 SSH agent（1Password / OpenSSH / Pageant），填 .pub 也走 agent。
 */
export function ConnectDialog({ preset, onCancel, onConnect, onSaveProfile }: Props) {
  const [name, setName] = useState(preset?.name ?? '')
  const [host, setHost] = useState(preset?.host ?? '')
  const [port, setPort] = useState(preset ? String(preset.port) : '22')
  const [username, setUsername] = useState(preset?.username ?? '')
  const [authMethod, setAuthMethod] = useState<'password' | 'key'>(preset?.authMethod ?? 'password')
  const [password, setPassword] = useState('')
  const [savePassword, setSavePassword] = useState(true)
  const [privateKeyPath, setPrivateKeyPath] = useState(preset?.privateKeyPath ?? '')
  const [passphrase, setPassphrase] = useState('')
  const [proxy, setProxy] = useState(preset?.proxy ?? '')
  const [save, setSave] = useState(true)
  const [autoReconnect, setAutoReconnect] = useState(true)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const pickKey = async (): Promise<void> => {
    try {
      const p = await window.bastion.pickPrivateKey()
      // 桌面 shim 的 pickPrivateKey 返回的是私钥文本（浏览器拿不到绝对路径）或路径；有值就回填
      if (p) setPrivateKeyPath(p)
    } catch (e) {
      setErr(`选择私钥失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }

  const validate = (): string | null => {
    const h = host.trim()
    const u = username.trim()
    const p = Number(port)
    if (!h || !u) return '请填写主机地址和用户名'
    if (!Number.isInteger(p) || p < 1 || p > 65535) return '端口无效（1-65535）'
    // key 认证允许私钥路径留空（走系统 SSH agent）；不再强制要求私钥文件
    return null
  }

  /** 档案对象：proxy 始终显式带上（清空时是空串；保存接口按「带 proxy 键就写回」处理） */
  const buildProfile = (): ConnectionProfile => {
    const h = host.trim()
    const u = username.trim()
    const p = Number(port)
    const keyPath = privateKeyPath.trim()
    const prof: ConnectionProfile = {
      id: preset?.id ?? crypto.randomUUID(),
      name: name.trim() || `${u}@${h}`,
      host: h,
      port: p,
      username: u,
      authMethod,
      proxy: proxy.trim(),
      // 保留原有连接模式（direct/bastion）；新档案不带 mode，由 Go 侧按默认（bastion）处理
      ...(preset?.mode ? { mode: preset.mode } : {})
    }
    if (authMethod === 'key' && keyPath) prof.privateKeyPath = keyPath
    return prof
  }

  const saveOnly = async (): Promise<void> => {
    if (!onSaveProfile) return
    const v = validate()
    if (v) {
      setErr(v)
      return
    }
    setErr(null)
    setSaving(true)
    try {
      await onSaveProfile(buildProfile())
    } catch (e) {
      setErr(`保存档案失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setSaving(false)
    }
  }

  const submit = () => {
    const v = validate()
    if (v) {
      setErr(v)
      return
    }
    const typedPassword = authMethod === 'password' ? password || undefined : undefined
    const typedPassphrase = authMethod === 'key' ? passphrase || undefined : undefined
    const opts: ConnectDialogResult = {
      password: typedPassword,
      save,
      autoReconnect,
      useStoredPassword: authMethod === 'password' && savePassword && !typedPassword,
      savePassword: authMethod === 'password' ? (savePassword ? (typedPassword ? true : undefined) : false) : undefined,
      authMethod,
      // key：留空传空串（= 走系统 SSH agent；shim 会回退 profile.privateKeyPath）
      privateKeyPath: authMethod === 'key' ? privateKeyPath.trim() : undefined,
      passphrase: typedPassphrase,
      useStoredPassphrase: false,
      savePassphrase: undefined
    }
    onConnect(buildProfile(), opts)
  }

  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>{preset ? '连接 / 编辑档案' : '新建连接'}</h2>

        <form
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <div className="modal-body">
            <label className="field">
              名称
              <input type="text" value={name} placeholder="例如：生产堡垒机" onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="field">
              主机地址
              <input type="text" value={host} placeholder="bastion.example.com 或 IP" onChange={(e) => setHost(e.target.value)} />
            </label>
            <div className="row">
              <label className="field">
                端口
                <input type="number" value={port} min={1} max={65535} onChange={(e) => setPort(e.target.value)} />
              </label>
              <label className="field">
                用户名
                <input type="text" value={username} placeholder="SSH 账号" onChange={(e) => setUsername(e.target.value)} />
              </label>
            </div>

            <label className="field">
              认证方式
              <select value={authMethod} onChange={(e) => setAuthMethod(e.target.value as 'password' | 'key')}>
                <option value="password">密码（堡垒机 + MFA）</option>
                <option value="key">私钥 / 系统 SSH agent</option>
              </select>
            </label>

            {authMethod === 'password' ? (
              <>
                <label className="field">
                  密码（可选）
                  <input
                    type="password"
                    value={password}
                    autoComplete="new-password"
                    placeholder={
                      preset?.hasStoredPassword
                        ? '已保存密码（本机加密），留空将使用已存密码，只需输入 MFA'
                        : '留空则认证时按提示输入；MFA 一律在认证时输入'
                    }
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </label>
                <label className="checkbox-field">
                  <input type="checkbox" checked={savePassword} onChange={(e) => setSavePassword(e.target.checked)} />
                  💾 保存密码到本机（Windows 加密存储；MFA 每次仍需输入）
                </label>
                {preset?.hasStoredPassword && !savePassword && (
                  <div className="muted" style={{ fontSize: 12 }}>
                    取消勾选并连接将清除本机已保存的密码
                  </div>
                )}
              </>
            ) : (
              <>
                <label className="field">
                  私钥文件（可留空 = 系统 SSH agent）
                  <div className="row" style={{ gap: 8 }}>
                    <input
                      type="text"
                      value={privateKeyPath}
                      placeholder="留空 = 走系统 SSH agent；或填私钥 / .pub 路径"
                      onChange={(e) => setPrivateKeyPath(e.target.value)}
                    />
                    <button type="button" className="btn" style={{ flex: '0 0 auto' }} onClick={() => void pickKey()}>
                      浏览
                    </button>
                  </div>
                </label>
                <div className="muted field-hint">
                  留空 = 走系统 SSH agent（1Password / OpenSSH / Pageant）；填 <code>.pub</code> 路径也会走 agent。
                  选了加密私钥时在下面填口令（口令不落盘，每次连接输入）。
                </div>
                <label className="field">
                  密钥口令（可选，无口令留空）
                  <input
                    type="password"
                    value={passphrase}
                    autoComplete="new-password"
                    placeholder="私钥加密时填写；无口令 / 走 agent 留空"
                    onChange={(e) => setPassphrase(e.target.value)}
                  />
                </label>
              </>
            )}

            <label className="field">
              本地 SSH 代理（可选）
              <input
                type="text"
                value={proxy}
                placeholder="socks5://127.0.0.1:7890 或 http://127.0.0.1:7891"
                onChange={(e) => setProxy(e.target.value)}
              />
            </label>
            <div className="muted field-hint">
              留空 = 跟随全局代理 / 直连；填 <code>direct</code> = 强制直连（忽略全局代理）；
              <code>socks5://…</code> / <code>http://…</code> = 经该本地代理连接（连接、⚡ CLI 等所有命令都生效）。
            </div>

            <label className="checkbox-field">
              <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />
              保存为连接档案（主机/端口/用户名/认证方式/代理）
            </label>
            <label className="checkbox-field">
              <input type="checkbox" checked={autoReconnect} onChange={(e) => setAutoReconnect(e.target.checked)} />
              掉线自动重连（凭据仅保留在内存，重连时只需重输 MFA）
            </label>
            {err && <div className="error">{err}</div>}
          </div>
          <div className="modal-actions">
            <button type="button" className="btn" onClick={onCancel}>
              取消
            </button>
            {onSaveProfile && (
              <button type="button" className="btn" disabled={saving} onClick={() => void saveOnly()}>
                {saving ? '保存中…' : '💾 仅保存档案'}
              </button>
            )}
            <button type="submit" className="btn primary">
              连接
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
