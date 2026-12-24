import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ConnectionProfile } from '../shared/types'
import {
  analyzeUploadTargets,
  checkTaskJsonSyntax,
  getTaskNameFromText,
  insertUploadsIntoTaskText,
  isValidTaskId,
  setTopLevelString
} from '../lib/deployEditor'
import { callBastion, errText } from '../lib/bastion'
import { ConfirmDialog } from './ConfirmDialog'

export interface DeployEditorOpen {
  mode: 'new' | 'edit'
  /** edit 模式：任务 id（= 文件名） */
  id?: string
  /** new 模式：模板默认档案 */
  presetProfile?: string
}

interface Props {
  open: DeployEditorOpen
  profiles: ConnectionProfile[]
  onClose: () => void
  /** 保存成功（plan 已刷新）→ 父组件刷新列表/选中任务 */
  onSaved: (res: { id: string; errors: string[]; warnings: string[] }) => void
  onToast: (kind: 'info' | 'error' | 'success', text: string) => void
}

function baseName(p: string): string {
  return p.split(/[\\/]/).pop() || p
}

function nameOfValue(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const n = (value as Record<string, unknown>).name
  return typeof n === 'string' ? n : undefined
}

/**
 * 部署任务编辑器（新建 / 编辑，JSONC 文本级编辑）：
 *  - 新建：`deployTemplate(默认档案)` 生成模板；任务名输入框 ↔ 文本 `"name"` 双向同步；任务 ID 可自动/可改；
 *  - 编辑：`deployGetTask(id)` 取文本；保存时 `deploySaveTask(id, text)`，展示返回 plan 的 errors/warnings；
 *  - 插入本地文件到 uploads：`pickFiles()` 选文件 → 选择「顶层 / 某个内联阶段」→ 保留注释/格式地追加路径
 *    （引用阶段 `{task:...}` 不可选；已有路径自动去重）；
 *  - JSON 语法错误本地即时提示；保存失败（服务端 400 等）与 plan 错误完整逐条展示；
 *  - 关闭时如有未保存修改 → 二次确认（不用 window.confirm）。
 */
export function DeployTaskEditor({ open, profiles, onClose, onSaved, onToast }: Props) {
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [loadedText, setLoadedText] = useState('')
  const [name, setName] = useState('')
  const [idInput, setIdInput] = useState('')
  /** 新建模式第一次保存成功后：切换为编辑模式（后续保存写同一个 id） */
  const [savedId, setSavedId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [planErrors, setPlanErrors] = useState<string[]>([])
  const [planWarnings, setPlanWarnings] = useState<string[]>([])
  const [planSource, setPlanSource] = useState<'load' | 'save' | null>(null)
  const [uploadTarget, setUploadTarget] = useState('')
  const [uploadBusy, setUploadBusy] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)

  const profilesRef = useRef(profiles)
  profilesRef.current = profiles
  const loadSeq = useRef(0)
  /** 用户是否在名称输入框里改过名（编辑无 name 的旧任务时，避免保存时凭空给文本补 name） */
  const nameTouchedRef = useRef(false)

  const isEditMode = open.mode === 'edit' || !!savedId
  const editId = open.mode === 'edit' ? open.id ?? '' : savedId ?? ''
  const dirty = !loading && !loadError && text !== loadedText

  const load = useCallback(async () => {
    const seq = ++loadSeq.current
    setLoading(true)
    setLoadError(null)
    setSaveError(null)
    setPlanErrors([])
    setPlanWarnings([])
    setPlanSource(null)
    setSavedId(null)
    setIdInput('')
    setText('')
    setLoadedText('')
    setName('')
    setConfirmClose(false)
    nameTouchedRef.current = false
    try {
      if (open.mode === 'edit') {
        const id = open.id ?? ''
        if (!id) throw new Error('缺少任务 ID')
        const res = await callBastion('deployGetTask', (api) => api.deployGetTask(id))
        if (seq !== loadSeq.current) return
        if (!res || res.ok === false || typeof res.text !== 'string') {
          setLoadError((res && res.error) || '读取任务失败（任务可能已被删除）')
          return
        }
        const t = res.text
        setText(t)
        setLoadedText(t)
        setName(getTaskNameFromText(t) ?? res.id ?? id)
        setPlanErrors(res.errors ?? res.plan?.errors ?? [])
        setPlanWarnings(res.warnings ?? res.plan?.warnings ?? [])
        setPlanSource('load')
      } else {
        const profile = open.presetProfile ?? profilesRef.current[0]?.name ?? ''
        const res = await callBastion('deployTemplate', (api) => api.deployTemplate(profile))
        if (seq !== loadSeq.current) return
        if (!res || res.ok === false || typeof res.text !== 'string') {
          setLoadError((res && res.error) || '读取新任务模板失败')
          return
        }
        const t = res.text
        setText(t)
        setLoadedText(t)
        setName(getTaskNameFromText(t) ?? '新任务')
      }
    } catch (e) {
      if (seq === loadSeq.current) setLoadError(errText(e))
    } finally {
      if (seq === loadSeq.current) setLoading(false)
    }
  }, [open.mode, open.id, open.presetProfile])

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open.mode, open.id, open.presetProfile])

  // 文本变化 → 更新语法/阶段分析/可用档案（轻量解析；每次按键重算）
  const syntax = useMemo(() => checkTaskJsonSyntax(text), [text])
  const analysis = useMemo(() => analyzeUploadTargets(text), [text])
  const parsedProfile = useMemo(() => {
    if (!syntax.ok) return ''
    const v = syntax.value
    if (!v || typeof v !== 'object' || Array.isArray(v)) return ''
    const p = (v as Record<string, unknown>).profile
    return typeof p === 'string' ? p : ''
  }, [syntax])

  // 目标不存在（文本改了阶段/切到单阶段）→ 自动落到第一个可用目标
  useEffect(() => {
    const vals = analysis.targets.map((t) => t.value)
    if (vals.length === 0) {
      if (uploadTarget !== '') setUploadTarget('')
      return
    }
    if (!vals.includes(uploadTarget)) setUploadTarget(vals[0])
  }, [analysis, uploadTarget])

  const target = analysis.targets.find((t) => t.value === uploadTarget) ?? analysis.targets[0]

  const onTextChange = (v: string): void => {
    setText(v)
    // 文本里改了 name → 名称输入框跟着变（双向同步；JSON 语法错时不动名称）
    const chk = checkTaskJsonSyntax(v)
    const parsedName = chk.ok ? nameOfValue(chk.value) : undefined
    if (parsedName !== undefined) {
      nameTouchedRef.current = false
      if (parsedName !== name) setName(parsedName)
    }
  }

  const onNameChange = (v: string): void => {
    setName(v)
    nameTouchedRef.current = true
    // 语法有效时同步写入文本里的 name（保留注释）；语法错误时先只改输入框，保存时会报语法错误
    const r = setTopLevelString(text, 'name', v)
    if (r.ok && r.text !== undefined) setText(r.text)
  }

  const onProfileChange = (v: string): void => {
    const r = setTopLevelString(text, 'profile', v)
    if (r.ok && r.text !== undefined) setText(r.text)
    else if (!r.ok) onToast('error', `改默认档案失败：${r.error || '文本不是合法 JSONC'}`)
  }

  const insertFiles = async (): Promise<void> => {
    if (!target) {
      onToast('error', analysis.note || '没有可插入 uploads 的目标')
      return
    }
    if (typeof window.bastion?.pickFiles !== 'function') {
      onToast('error', '桌面接口 window.bastion.pickFiles 不可用（shim 可能未更新）')
      return
    }
    setUploadBusy(true)
    try {
      const paths = await window.bastion.pickFiles()
      if (!paths || paths.length === 0) {
        onToast('info', '未选择文件（或文件选择被取消）')
        return
      }
      const res = insertUploadsIntoTaskText(text, paths, target.value)
      if (!res.ok || res.text === undefined) {
        onToast('error', `插入 uploads 失败：${res.error || '未知错误'}`)
        return
      }
      if (res.added === 0) {
        onToast('info', `文件已在${target.label}中（未重复添加）`)
        return
      }
      setText(res.text)
      onToast(
        'success',
        `已插入 ${res.added} 个文件到${target.label}（保存后生效）${res.existed > 0 ? `；${res.existed} 个已存在未重复` : ''}`
      )
    } catch (e) {
      onToast('error', `选择文件失败：${errText(e)}`)
    } finally {
      setUploadBusy(false)
    }
  }

  const doSave = async (): Promise<void> => {
    if (saving || loading || loadError) return
    const raw = text
    if (!raw.trim()) {
      setSaveError('任务内容是空的，至少写一个 { ... } 任务对象')
      return
    }
    const idToUse = open.mode === 'edit' ? open.id ?? '' : savedId ?? idInput.trim()
    if (open.mode === 'new' && !savedId && idToUse && !isValidTaskId(idToUse)) {
      setSaveError('任务 ID 只能包含字母、数字、下划线、短横线和中文（不能有 / \\ 空格等）')
      return
    }
    // 保存前把名称输入框的值同步进文本（用户只改了名称、或文本语法刚修好）
    const parsedName = getTaskNameFromText(raw)
    const trimmedName = name.trim()
    let textToSave = raw
    const shouldPatchName =
      trimmedName !== '' && (parsedName !== undefined ? parsedName !== trimmedName : nameTouchedRef.current)
    if (shouldPatchName) {
      const r = setTopLevelString(raw, 'name', trimmedName)
      if (r.ok && r.text !== undefined) {
        textToSave = r.text
        setText(textToSave)
      }
    }
    setSaving(true)
    setSaveError(null)
    try {
      const res = await callBastion('deploySaveTask', (api) => api.deploySaveTask(idToUse || undefined, textToSave))
      if (!res || res.ok === false) {
        setSaveError((res && res.error) || '保存失败')
        const errs = res && Array.isArray(res.errors) ? res.errors : []
        const warns = res && Array.isArray(res.warnings) ? res.warnings : []
        if (errs.length > 0 || warns.length > 0) {
          setPlanErrors(errs)
          setPlanWarnings(warns)
          setPlanSource('save')
        } else {
          setPlanErrors([])
          setPlanWarnings([])
          setPlanSource(null)
        }
        return
      }
      const errors = res.errors ?? res.plan?.errors ?? []
      const warnings = res.warnings ?? res.plan?.warnings ?? []
      const newId = res.id || idToUse || ''
      setPlanErrors(errors)
      setPlanWarnings(warnings)
      setPlanSource('save')
      setLoadedText(textToSave)
      if (open.mode === 'new' && newId) {
        setSavedId(newId)
        setIdInput(newId)
      }
      onSaved({ id: newId, errors, warnings })
      onToast(
        errors.length > 0 ? 'error' : warnings.length > 0 ? 'info' : 'success',
        errors.length > 0
          ? `任务已保存，但配置有 ${errors.length} 条错误（见下方「配置检查」，修复后再运行）`
          : warnings.length > 0
            ? `任务已保存（${warnings.length} 条警告，见下方）`
            : '任务已保存'
      )
    } catch (e) {
      setSaveError(errText(e))
    } finally {
      setSaving(false)
    }
  }

  const requestClose = (): void => {
    if (saving) return
    if (dirty) setConfirmClose(true)
    else onClose()
  }

  const knownProfileNames = profiles.map((p) => p.name).filter(Boolean)

  return (
    <>
      <div className="modal-backdrop" onClick={requestClose}>
        <div
          className="modal deploy-editor-modal"
          onClick={(e) => e.stopPropagation()}
          role="dialog"
          aria-modal="true"
          aria-label={isEditMode ? '编辑部署任务' : '新建部署任务'}
        >
          <div className="deploy-editor-head">
            <h2>{isEditMode ? '✎ 编辑部署任务' : '＋ 新建部署任务'}</h2>
            {savedId && <span className="deploy-id-badge">已保存 · id：{savedId}</span>}
            {dirty && <span className="deploy-dirty-badge">● 未保存</span>}
            <span style={{ flex: 1 }} />
            <button type="button" className="icon-btn" title="关闭" onClick={requestClose}>
              ✕
            </button>
          </div>

          {loading && <div className="muted deploy-editor-loading">读取任务模板 / 任务内容中…</div>}

          {loadError && (
            <div className="deploy-err-box">
              <div className="deploy-err-title">加载失败</div>
              <div>{loadError}</div>
              <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
                <button type="button" className="mini-btn" onClick={() => void load()}>
                  ⟳ 重试
                </button>
                <button type="button" className="mini-btn" onClick={onClose}>
                  关闭
                </button>
              </div>
            </div>
          )}

          {!loading && !loadError && (
            <>
              <div className="row deploy-editor-row">
                <label className="field" style={{ flex: 2 }}>
                  任务名称
                  <input
                    type="text"
                    value={name}
                    placeholder="例如：部署 dcgm 监控配置"
                    onChange={(e) => onNameChange(e.target.value)}
                  />
                </label>
                <label className="field" style={{ flex: 1 }}>
                  任务 ID（文件名，唯一）
                  {isEditMode ? (
                    <input type="text" value={editId} readOnly title="任务 ID = 文件名，保存时不可修改" />
                  ) : (
                    <input
                      type="text"
                      value={idInput}
                      placeholder="留空 = 按任务名自动生成"
                      onChange={(e) => setIdInput(e.target.value)}
                    />
                  )}
                </label>
              </div>
              <div className="muted deploy-editor-hint">
                任务 ID 规则：<code>[A-Za-z0-9_\-\u4e00-\u9fa5]+</code>（字母 / 数字 / 下划线 / 短横线 / 中文，不能有空格与路径分隔符）；
                名称与 ID 都会同步到下方文本。可用档案：{knownProfileNames.length > 0 ? knownProfileNames.join('、') : '（暂无档案，请先在左侧新建连接档案）'}
              </div>

              {!isEditMode && (
                <label className="field deploy-profile-select">
                  默认档案（写入模板的 <code>"profile"</code>；之后可在下方 JSON 里改成多阶段 / 其他档案）
                  <select value={parsedProfile} onChange={(e) => onProfileChange(e.target.value)} disabled={!syntax.ok}>
                    {!knownProfileNames.includes(parsedProfile) && (
                      <option value={parsedProfile}>{parsedProfile || '（空 —— 请选择档案）'}</option>
                    )}
                    {knownProfileNames.map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <div className="deploy-editor-label-row">
                <span className="field-label">任务文本（JSONC，可写注释 / 多阶段 stages / 引用 task；保存时由服务端校验）</span>
                <span
                  className={`deploy-syntax ${syntax.ok ? 'ok' : 'bad'}`}
                  title={syntax.ok ? 'JSONC 语法正常（保存时仍由服务端最终校验）' : syntax.error}
                >
                  {syntax.ok ? '✓ JSON 语法正常' : `✗ JSON 语法错误：${syntax.error}`}
                </span>
              </div>
              <textarea
                className="deploy-json-editor"
                value={text}
                spellCheck={false}
                wrap="off"
                onChange={(e) => onTextChange(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                    e.preventDefault()
                    void doSave()
                  }
                }}
                placeholder="加载中…"
              />

              <div className="deploy-upload-box">
                <div className="deploy-upload-head">
                  <span className="field-label">上传文件（uploads）— 选本地文件后插入到指定目标（保留注释与格式，保存后生效）</span>
                </div>
                {!analysis.ok ? (
                  <div className="error deploy-upload-err">无法分析 uploads 目标：{analysis.error}</div>
                ) : analysis.targets.length === 0 ? (
                  <div className="deploy-warn-box">
                    {analysis.note || '没有可插入 uploads 的目标（阶段全是引用其他任务？）'}
                  </div>
                ) : (
                  <>
                    <div className="deploy-upload-controls">
                      <label className="deploy-upload-target">
                        插入到：
                        <select
                          value={target?.value ?? ''}
                          onChange={(e) => setUploadTarget(e.target.value)}
                          disabled={uploadBusy}
                        >
                          {analysis.targets.map((t) => (
                            <option key={t.value} value={t.value}>
                              {t.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button
                        type="button"
                        className="mini-btn"
                        onClick={() => void insertFiles()}
                        disabled={uploadBusy || !target}
                        title="用系统文件选择框选本地文件，路径追加到所选 uploads"
                      >
                        {uploadBusy ? '选择中…' : '📎 选择本地文件并插入'}
                      </button>
                      <span className="muted deploy-upload-current-label">当前 uploads：</span>
                      {target && target.uploads.length > 0 ? (
                        <span className="deploy-upload-chips">
                          {target.uploads.map((p, i) => (
                            <span key={`${p}-${i}`} className="deploy-upload-chip" title={p}>
                              📄 {baseName(p)}
                            </span>
                          ))}
                        </span>
                      ) : (
                        <span className="muted">（空）</span>
                      )}
                    </div>
                    {analysis.note && <div className="muted deploy-upload-note">{analysis.note}</div>}
                    <div className="muted deploy-upload-note">
                      引用阶段（<code>{'{ task: "..." }'}</code>）不可选，也不可加文件；顶层 <code>uploads</code> 只在没有 <code>stages</code> 的单阶段任务生效。
                    </div>
                  </>
                )}
              </div>

              {(saveError || planSource || planErrors.length > 0 || planWarnings.length > 0) && (
                <div className="deploy-check">
                  <div className="deploy-check-head">
                    配置检查
                    {planSource === 'save' && '（最近一次保存）'}
                    {planSource === 'load' && '（加载时）'}
                    {dirty && planSource && <span className="muted"> · 文本已修改，保存后会重新校验</span>}
                  </div>
                  {saveError && (
                    <div className="deploy-err-box">
                      <div className="deploy-err-title">✗ 保存失败</div>
                      <div>{saveError}</div>
                    </div>
                  )}
                  {planErrors.length > 0 && (
                    <div className="deploy-err-box">
                      <div className="deploy-err-title">配置错误（{planErrors.length}）</div>
                      <ul className="deploy-issue-list">
                        {planErrors.map((e, i) => (
                          <li key={i}>{e}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {planWarnings.length > 0 && (
                    <div className="deploy-warn-box">
                      <div className="deploy-warn-title">警告（{planWarnings.length}）</div>
                      <ul className="deploy-issue-list">
                        {planWarnings.map((w, i) => (
                          <li key={i}>{w}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {planSource && !saveError && planErrors.length === 0 && planWarnings.length === 0 && (
                    <div className="deploy-ok-box">✓ 未发现配置错误 / 警告</div>
                  )}
                </div>
              )}

              <div className="modal-actions deploy-editor-actions">
                <span className="muted deploy-editor-foot-hint">
                  {dirty
                    ? '● 有未保存的修改（关闭前会确认）'
                    : savedId || open.mode === 'edit'
                      ? '已保存 · 保存后立即生效（共享任务目录 ~/.bastionshell/deploy-tasks/）'
                      : '提示：保存后才会写入共享任务目录'}
                  <span> · Ctrl+S 保存</span>
                </span>
                <button type="button" className="btn" onClick={requestClose} disabled={saving}>
                  关闭
                </button>
                <button type="button" className="btn primary" onClick={() => void doSave()} disabled={saving}>
                  {saving ? '保存中…' : '💾 保存'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {confirmClose && (
        <ConfirmDialog
          title="放弃未保存的修改？"
          confirmLabel="放弃并关闭"
          danger
          onCancel={() => setConfirmClose(false)}
          onConfirm={() => {
            setConfirmClose(false)
            onClose()
          }}
        >
          <div>任务文本 / 名称 / 插入的 uploads 有未保存的修改，关闭后将丢失。</div>
        </ConfirmDialog>
      )}
    </>
  )
}
