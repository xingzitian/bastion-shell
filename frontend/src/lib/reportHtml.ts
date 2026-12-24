/**
 * 部署报告 iframe 的 srcDoc 预处理（纯函数）。
 *
 * 报告 HTML 由扩展侧 `core/deployReportView.ts` 的 `buildReportHtml(..., {mode:'desktop'})` 生成：
 *   - desktop 模式自带深色兜底 CSS（DESKTOP_CSS 覆盖 body/卡片/代码块/按钮等）；
 *   - 但基础样式里仍引用了一些 `--vscode-*` 变量（字体、面板边框、代码字体等），
 *     iframe 里没有 VS Code 宿主注入这些变量 → 这些声明在计算值阶段失效（字体回退、卡片边框消失）。
 * 这里**仅在报告自己没定义 `--vscode-foreground` 时**，往 `<head>` 前注入一小段只定义变量的
 * `:root { ... }`（不写任何 body/元素规则，不会覆盖 DESKTOP_CSS 的深色配色）。
 */

const ROOT_VARS_CSS = `
  :root {
    --vscode-foreground: #d4d4d4;
    --vscode-font-family: 'Segoe UI', 'Microsoft YaHei', sans-serif;
    --vscode-panel-border: #3c3c3c;
    --vscode-editorWidget-background: #252526;
    --vscode-editor-font-family: Consolas, 'Cascadia Mono', 'Courier New', monospace;
    --vscode-textCodeBlock-background: #2d2d2d;
    --vscode-button-background: #0e639c;
    --vscode-button-foreground: #ffffff;
    --vscode-button-hoverBackground: #1177bb;
    --vscode-descriptionForeground: #9d9d9d;
    --vscode-errorForeground: #f85149;
    --vscode-editorWarning-foreground: #d29922;
    --vscode-testing-iconPassed: #3fb950;
    --vscode-testing-iconFailed: #f85149;
  }
`

export function prepareReportSrcDoc(html: string): string {
  const src = String(html ?? '')
  if (!src) return src
  // 报告自己已经定义了变量（或将来 desktop 模式把 :root 写进 html）→ 不动
  if (/--vscode-foreground\s*:/.test(src)) return src
  if (!/<\/head>/i.test(src)) return src
  return src.replace(/<\/head>/i, `<style>${ROOT_VARS_CSS}</style>\n</head>`)
}

/** 报告 iframe 的 postMessage 协议：`{source:'bastion-deploy-report', type:'rerunHost', host}` */
export interface DeployReportMessage {
  type: 'rerunHost'
  host: string
}

/**
 * 校验报告 iframe 发来的消息（只认 `source === 'bastion-deploy-report'` 且 `type === 'rerunHost'` + 非空 host）。
 * 其它来源 / 其它类型（sendToAI、openMarkdown 等）一律忽略。
 */
export function parseDeployReportMessage(data: unknown): DeployReportMessage | null {
  if (!data || typeof data !== 'object') return null
  const d = data as Record<string, unknown>
  if (d.source !== 'bastion-deploy-report') return null
  if (d.type !== 'rerunHost') return null
  if (typeof d.host !== 'string') return null
  const host = d.host.trim()
  if (!host) return null
  return { type: 'rerunHost', host }
}
