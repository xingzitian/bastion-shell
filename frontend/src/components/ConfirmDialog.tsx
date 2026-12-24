import type { ReactNode } from 'react'

interface Props {
  title: string
  children?: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  /** 危险操作：确认按钮用红色 */
  danger?: boolean
  /** 处理中：禁用按钮（防重复点） */
  busy?: boolean
  onConfirm: () => void
  onCancel: () => void
}

/**
 * 通用二次确认弹窗。
 * 不用 `window.confirm` / `window.prompt`：WebView2 里宿主没转发脚本对话框时会静默返回 null，
 * 表现为「点了没反应」（见 CredentialDialog 里的同类说明）。
 */
export function ConfirmDialog({
  title,
  children,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger,
  busy,
  onConfirm,
  onCancel
}: Props) {
  return (
    <div
      className="modal-backdrop confirm-backdrop"
      onClick={() => {
        if (!busy) onCancel()
      }}
    >
      <div className="modal confirm-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <h2>{title}</h2>
        {children && <div className="confirm-body">{children}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`btn primary ${danger ? 'danger-btn' : ''}`}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? '处理中…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
