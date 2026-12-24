/**
 * 旧版 localStorage 部署任务（`bastion-shell-deploy-tasks`）→ 共享任务迁移。
 *
 * 旧版 DeployDialog 把任务（单阶段：profileId/hosts/uploads/preCommand/script/userChoice）存在
 * localStorage；0.9.8 起统一走共享 `~/.bastionshell/deploy-tasks/`（与扩展共用）。
 * 首次打开部署页时：
 *   - 按**档案名**匹配当前档案列表（旧 profileId 就是档案名/桌面 id）；
 *   - 每个任务转成单阶段任务 JSON（preCommand/script 多行字符串 → 按行拆数组），
 *     id 沿用旧 id（合法时）并在冲突时加后缀，**绝不覆盖已有共享任务**；
 *   - 逐条 `deploySaveTask`；成功的从旧数据里移除，跳过（档案找不到）/失败的保留并汇总提示；
 *   - 全部成功 → 删掉 localStorage key。
 */
import type { ConnectionProfile } from '../shared/types'
import { clearTasks, loadTasks, persistTasks } from './deployTasks'
import { planLegacyMigration } from './deployEditor'
import type { LegacyDeployTaskLike } from './deployEditor'
import { callBastion, errText } from './bastion'

export interface MigrationSummary {
  /** 旧数据里的任务总数 */
  attempted: number
  /** 成功写入共享任务的数量 */
  migrated: number
  migratedNames: string[]
  skipped: Array<{ name: string; reason: string }>
  failed: Array<{ name: string; reason: string }>
  /** 仍未迁移、继续留在 localStorage 里的旧任务（跳过 + 失败），可稍后重试 */
  remaining: number
}

/**
 * 执行一次迁移（可重复调用；幂等：旧数据里已成功的会被移除）。
 * 没有旧数据时返回 null（不打扰用户）。
 */
export async function migrateLegacyDeployTasks(
  profiles: Array<Pick<ConnectionProfile, 'id' | 'name'>>,
  existingIds: Iterable<string>
): Promise<MigrationSummary | null> {
  let legacy: LegacyDeployTaskLike[] = []
  try {
    legacy = loadTasks()
  } catch {
    return null
  }
  if (!Array.isArray(legacy) || legacy.length === 0) return null

  const plan = planLegacyMigration(legacy, profiles, existingIds)
  const migratedNames: string[] = []
  const migratedSet = new Set<LegacyDeployTaskLike>()
  const failed: Array<{ name: string; reason: string }> = []

  for (const item of plan.items) {
    try {
      const res = await callBastion('deploySaveTask', (api) => api.deploySaveTask(item.id, item.text))
      if (res && res.ok) {
        migratedNames.push(item.name)
        migratedSet.add(item.legacy)
      } else {
        failed.push({ name: item.name, reason: (res && res.error) || '保存失败' })
      }
    } catch (e) {
      failed.push({ name: item.name, reason: errText(e) })
    }
  }

  // 未成功（跳过 + 失败）的旧任务留在 localStorage，方便用户修好档案/后端后重试
  const remainingTasks = legacy.filter((t) => !migratedSet.has(t))
  try {
    if (remainingTasks.length === 0) clearTasks()
    else persistTasks(remainingTasks as Parameters<typeof persistTasks>[0])
  } catch {
    /* localStorage 不可用：旧数据还在，最坏下次重复提示 */
  }

  return {
    attempted: legacy.length,
    migrated: migratedNames.length,
    migratedNames,
    skipped: plan.skipped,
    failed,
    remaining: remainingTasks.length
  }
}

let inflight: Promise<MigrationSummary | null> | null = null

/**
 * 并发去重版：页面关闭后立刻重开（或快速连点「重试迁移」）时，加入正在进行的那一次，
 * 避免两次迁移同时跑、把同一批旧任务各保存一份（第二次按已存在 id 加后缀 → 重复任务）。
 */
export function migrateLegacyDeployTasksShared(
  profiles: Array<Pick<ConnectionProfile, 'id' | 'name'>>,
  existingIds: Iterable<string>
): Promise<MigrationSummary | null> {
  if (inflight) return inflight
  const p = migrateLegacyDeployTasks(profiles, existingIds).finally(() => {
    if (inflight === p) inflight = null
  })
  inflight = p
  return p
}
