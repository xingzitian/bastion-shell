/**
 * `window.bastion` 调用小工具：统一错误文案 + 缺方法时的可读报错。
 * （运行期实现在 `public/shim.js`；0.9.8 新方法由 T4 补齐，若桌面壳还是旧版直接报清楚。）
 */
import type { BastionApi } from '../shared/types'

export function errText(err: unknown): string {
  if (err instanceof Error) return err.message || String(err)
  return String(err)
}

/**
 * 调 `window.bastion` 的一个方法：
 *   - `window.bastion` / 方法不存在 → 明确提示 shim 未更新（而不是 `undefined is not a function`）；
 *   - 网络异常等 throw → 原样抛出（已转成 Error）。
 * 注意：业务失败（`{ok:false,...}`）不会 throw，由调用方判断 `res.ok`。
 */
export async function callBastion<T>(name: keyof BastionApi, invoke: (api: BastionApi) => Promise<T>): Promise<T> {
  const api = (typeof window !== 'undefined' ? window.bastion : undefined) as BastionApi | undefined
  if (!api) throw new Error('桌面接口 window.bastion 未加载（shim 未注入）')
  const fn = (api as unknown as Record<string, unknown>)[String(name)]
  if (typeof fn !== 'function') {
    throw new Error(`桌面接口 window.bastion.${String(name)} 不可用（shim 可能未更新，请重启桌面端）`)
  }
  try {
    return await invoke(api)
  } catch (err) {
    throw new Error(errText(err))
  }
}
