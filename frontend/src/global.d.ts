/**
 * `window.bastion` 的全局类型声明。
 *
 * 运行时的实现来自 `public/shim.js`（Wails WebView 在 React bundle 之前加载），
 * 这里只负责让 TS 认识它；接口形状定义在 `shared/types.ts` 的 `BastionApi`。
 */
import type { BastionApi } from './shared/types'

declare global {
  interface Window {
    bastion: BastionApi
  }
}

export {}
