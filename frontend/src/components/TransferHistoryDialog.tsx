import { useCallback, useEffect, useState } from 'react'
import type { TransferRecord } from '../shared/types'
import {
  directionLabel,
  formatBytes,
  formatDuration,
  formatTime,
  transferMethodLabel
} from '../lib/format'
import { callBastion, errText } from '../lib/bastion'

interface Props {
  onClose: () => void
  onToast: (kind: 'info' | 'error' | 'success', text: string) => void
}

/**
 * 传输历史弹窗：`transferHistory()` → 时间 / 方向 / 文件名 / 大小 / 耗时 / 方法(sftp/rz/sz) /
 * 成功或失败原因 / 档案 / 远端路径；支持刷新与清空（行内二次确认，不用 window.confirm——
 * WebView2 里宿主没转发脚本对话框时会静默返回 null）。
 */
export function TransferHistoryDialog({ onClose, onToast }: Props) {
  const [records, setRecords] = useState<TransferRecord[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loadedAt, setLoadedAt] = useState<number>(0)
  const [confirmClear, setConfirmClear] = useState(false)
  const [clearing, setClearing] = useState(false)

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    setError(null)
    try {
      const res = await callBastion('transferHistory', (api) => api.transferHistory())
      if (!res || res.ok === false) {
        setError((res && res.error) || '读取传输历史失败')
        setRecords([])
      } else {
        setRecords(Array.isArray(res.records) ? res.records : [])
      }
      setLoadedAt(Date.now())
    } catch (e) {
      setError(errText(e))
      setRecords([])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const doClear = async (): Promise<void> => {
    setClearing(true)
    try {
      const res = await callBastion('clearTransferHistory', (api) => api.clearTransferHistory())
      if (!res || res.ok === false) {
        const msg = (res && res.error) || '清空失败'
        setError(msg)
        onToast('error', `清空传输历史失败：${msg}`)
        return
      }
      setConfirmClear(false)
      setRecords([])
      onToast('success', '传输历史已清空')
    } catch (e) {
      const msg = errText(e)
      setError(msg)
      onToast('error', `清空传输历史失败：${msg}`)
    } finally {
      setClearing(false)
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal transfer-history-modal" onClick={(e) => e.stopPropagation()}>
        <h2>📜 传输历史</h2>
        <div className="th-toolbar">
          <span className="muted">
            共 {records.length} 条
            {loadedAt > 0 && ` · 最近刷新 ${formatTime(loadedAt)}`}
            <span> · 最新在前，最多保留 200 条（与扩展共用 ~/.bastionshell/transferHistory.jsonc）</span>
          </span>
          <span style={{ flex: 1 }} />
          <button type="button" className="mini-btn" onClick={() => void load()} disabled={loading || clearing}>
            {loading ? '刷新中…' : '⟳ 刷新'}
          </button>
          <button
            type="button"
            className="mini-btn danger"
            onClick={() => setConfirmClear(true)}
            disabled={loading || clearing || records.length === 0}
            title={records.length === 0 ? '没有可清空的记录' : '清空全部传输历史'}
          >
            🗑 清空
          </button>
          <button type="button" className="btn" onClick={onClose}>
            关闭
          </button>
        </div>

        {confirmClear && (
          <div className="th-confirm">
            <span>确定清空全部传输历史（{records.length} 条）？清空后不可恢复。</span>
            <span style={{ flex: 1 }} />
            <button type="button" className="btn" onClick={() => setConfirmClear(false)} disabled={clearing}>
              取消
            </button>
            <button type="button" className="btn danger-btn" onClick={() => void doClear()} disabled={clearing}>
              {clearing ? '清空中…' : '确认清空'}
            </button>
          </div>
        )}

        {error && (
          <div className="th-error-box">
            <span className="error">{error}</span>
            <button type="button" className="mini-btn" onClick={() => void load()}>
              重试
            </button>
          </div>
        )}

        {!error && loading && records.length === 0 && <div className="muted th-empty">读取中…</div>}

        {!error && !loading && records.length === 0 && (
          <div className="th-empty">
            <div>暂无传输记录</div>
            <div className="muted" style={{ fontSize: 12 }}>
              上传（拖拽 / 部署上传 / AI 写入）与下载完成后会记录在这里。
            </div>
          </div>
        )}

        {records.length > 0 && (
          <div className="th-table-wrap">
            <table className="th-table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>方向</th>
                  <th>文件 / 远端路径</th>
                  <th>大小</th>
                  <th>耗时</th>
                  <th>方法</th>
                  <th>状态</th>
                  <th>档案</th>
                </tr>
              </thead>
              <tbody>
                {records.map((r, i) => {
                  const ok = r.ok === true
                  const failed = r.ok === false
                  const size = typeof r.bytesSent === 'number' && r.bytesSent > 0 ? r.bytesSent : r.bytesTotal
                  const dur =
                    typeof r.startedAt === 'number' && typeof r.endedAt === 'number'
                      ? r.endedAt - r.startedAt
                      : undefined
                  return (
                    <tr key={r.id ?? `${r.startedAt ?? ''}-${i}`} className={failed ? 'failed' : ok ? 'ok' : ''}>
                      <td className="th-time" title={r.startedAt ? new Date(r.startedAt).toLocaleString() : ''}>
                        {formatTime(r.startedAt)}
                      </td>
                      <td className="th-dir">
                        <span className={r.direction === 'send' ? 'th-up' : 'th-down'}>
                          {r.direction === 'send' ? '⬆' : '⬇'} {directionLabel(r.direction)}
                        </span>
                      </td>
                      <td className="th-file">
                        <div className="th-name" title={r.localPath || r.name}>
                          {r.name || '（未命名）'}
                        </div>
                        {r.remotePath && (
                          <div className="th-path" title={r.remotePath}>
                            远端：{r.remotePath}
                          </div>
                        )}
                        {r.localPath && (
                          <div className="th-path" title={r.localPath}>
                            本地：{r.localPath}
                          </div>
                        )}
                        {r.note && <div className="th-note">{r.note}</div>}
                      </td>
                      <td className="th-size">{typeof size === 'number' ? formatBytes(size) : '—'}</td>
                      <td className="th-dur">{dur !== undefined ? formatDuration(dur) : '—'}</td>
                      <td className="th-method">{transferMethodLabel(r.method)}</td>
                      <td className="th-status">
                        {ok && <span className="th-ok">✓ 成功</span>}
                        {failed && (
                          <>
                            <span className="th-bad">✗ 失败</span>
                            <div className="th-err" title={r.error || ''}>
                              {r.error || '未知原因'}
                            </div>
                          </>
                        )}
                        {!ok && !failed && <span className="muted">…</span>}
                      </td>
                      <td className="th-profile" title={r.profile || ''}>
                        {r.profile || '—'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
