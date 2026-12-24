/**
 * 部署任务编辑器（纯函数，无 React/DOM 依赖，可直接被 node 测试）：
 *   - JSONC 解析（带注释 / 尾逗号；错误带行列号）——用于语法提示、阶段分析与「插入 uploads」；
 *   - **保留注释/格式的文本级插入**：把本地文件路径追加到顶层或某个内联阶段的 `uploads`；
 *   - 新建任务时在文本里同步顶层 `name`（任务名输入框 ↔ 文本双向同步）；
 *   - 旧 localStorage 任务（单阶段）→ 共享任务 JSON 的计划（迁移用）。
 *
 * 注意：保存写入仍由服务端校验（`deploySaveTask`）；这里的解析只做编辑辅助与本地提示，
 * 不替代服务端（`jsonc` 语法以服务端为准）。
 */
import type { DeployTask } from '../shared/types'

// ────────────────────────────────────────────────────────────────
// 1. JSONC 解析（带位置信息，保留注释的文本编辑靠它）
// ────────────────────────────────────────────────────────────────

export interface JsoncObjectNode {
  kind: 'object'
  start: number
  end: number
  entries: Array<{ key: string; keyStart: number; keyEnd: number; value: JsoncNode }>
}

export interface JsoncArrayNode {
  kind: 'array'
  start: number
  end: number
  items: JsoncNode[]
}

export interface JsoncScalarNode {
  kind: 'string' | 'number' | 'boolean' | 'null'
  start: number
  end: number
  value: string | number | boolean | null
}

export type JsoncNode = JsoncObjectNode | JsoncArrayNode | JsoncScalarNode

class JsoncParseError extends Error {
  line: number
  col: number
  constructor(message: string, line: number, col: number) {
    super(message)
    this.name = 'JsoncParseError'
    this.line = line
    this.col = col
  }
}

function parseTree(text: string): { ok: true; root: JsoncNode } | { ok: false; error: string } {
  const s = String(text ?? '')
  const n = s.length
  let i = 0
  let line = 1
  let col = 1

  const adv = (count = 1): void => {
    for (let k = 0; k < count && i < n; k++) {
      if (s[i] === '\n') {
        line++
        col = 1
      } else {
        col++
      }
      i++
    }
  }

  const fail = (msg: string): never => {
    throw new JsoncParseError(`${msg}（第 ${line} 行第 ${col} 列）`, line, col)
  }

  const skipWs = (): void => {
    while (i < n) {
      const c = s[i]
      if (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === '\ufeff') {
        adv()
        continue
      }
      if (c === '/' && s[i + 1] === '/') {
        while (i < n && s[i] !== '\n') adv()
        continue
      }
      if (c === '/' && s[i + 1] === '*') {
        adv(2)
        let closed = false
        while (i < n) {
          if (s[i] === '*' && s[i + 1] === '/') {
            adv(2)
            closed = true
            break
          }
          adv()
        }
        if (!closed) fail('块注释 /* 没有闭合')
        continue
      }
      break
    }
  }

  const parseString = (): JsoncScalarNode => {
    const start = i
    if (s[i] !== '"') fail('这里应该是字符串（缺少双引号）')
    adv()
    let out = ''
    while (i < n) {
      const c = s[i]
      if (c === '"') {
        adv()
        return { kind: 'string', start, end: i, value: out }
      }
      if (c === '\\') {
        adv()
        if (i >= n) fail('字符串里的转义不完整')
        const e = s[i]
        if (e === '"' || e === '\\' || e === '/') {
          out += e
          adv()
        } else if (e === 'b') {
          out += '\b'
          adv()
        } else if (e === 'f') {
          out += '\f'
          adv()
        } else if (e === 'n') {
          out += '\n'
          adv()
        } else if (e === 'r') {
          out += '\r'
          adv()
        } else if (e === 't') {
          out += '\t'
          adv()
        } else if (e === 'u') {
          adv()
          const hex = s.slice(i, i + 4)
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('\\u 后面需要 4 位十六进制数')
          out += String.fromCharCode(parseInt(hex, 16))
          adv(4)
        } else {
          fail(`不支持的转义 \\${e}`)
        }
        continue
      }
      if (c === '\n' || c === '\r') fail('字符串里不能直接换行（请写成 \\n）')
      out += c
      adv()
    }
    return fail('字符串没有闭合（缺少 "）')
  }

  const parseNumber = (): JsoncScalarNode => {
    const start = i
    const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(s.slice(i))
    if (!m) return fail('数字格式不对')
    adv(m[0].length)
    return { kind: 'number', start, end: i, value: Number(m[0]) }
  }

  const parseValue = (): JsoncNode => {
    skipWs()
    if (i >= n) fail('内容不完整（缺少值）')
    const c = s[i]
    if (c === '{') return parseObject()
    if (c === '[') return parseArray()
    if (c === '"') return parseString()
    if (c === '-' || (c >= '0' && c <= '9')) return parseNumber()
    if (s.startsWith('true', i)) {
      const start = i
      adv(4)
      return { kind: 'boolean', start, end: i, value: true }
    }
    if (s.startsWith('false', i)) {
      const start = i
      adv(5)
      return { kind: 'boolean', start, end: i, value: false }
    }
    if (s.startsWith('null', i)) {
      const start = i
      adv(4)
      return { kind: 'null', start, end: i, value: null }
    }
    return fail(`意外的字符 ${JSON.stringify(c)}`)
  }

  const parseObject = (): JsoncObjectNode => {
    const start = i
    adv() // {
    const entries: JsoncObjectNode['entries'] = []
    while (true) {
      skipWs()
      if (i >= n) fail('对象没有闭合（缺少 }）')
      if (s[i] === '}') {
        adv()
        break
      }
      if (s[i] !== '"') fail('对象的键必须是字符串（要加双引号）')
      const keyNode = parseString()
      skipWs()
      if (s[i] !== ':') fail('键后面缺少冒号 :')
      adv()
      const value = parseValue()
      entries.push({ key: String(keyNode.value), keyStart: keyNode.start, keyEnd: keyNode.end, value })
      skipWs()
      if (s[i] === ',') {
        adv()
        continue
      }
      if (s[i] === '}') {
        adv()
        break
      }
      fail('对象里缺少逗号 , 或 }')
    }
    return { kind: 'object', start, end: i, entries }
  }

  const parseArray = (): JsoncArrayNode => {
    const start = i
    adv() // [
    const items: JsoncNode[] = []
    while (true) {
      skipWs()
      if (i >= n) fail('数组没有闭合（缺少 ]）')
      if (s[i] === ']') {
        adv()
        break
      }
      items.push(parseValue())
      skipWs()
      if (s[i] === ',') {
        adv()
        continue
      }
      if (s[i] === ']') {
        adv()
        break
      }
      fail('数组里缺少逗号 , 或 ]')
    }
    return { kind: 'array', start, end: i, items }
  }

  try {
    skipWs()
    if (i >= n) return { ok: false, error: '内容是空的（至少写一个 { ... } 任务对象）' }
    const root = parseValue()
    skipWs()
    if (i < n) fail('JSON 结束后还有多余内容（检查是否多了 } 或 ]）')
    return { ok: true, root }
  } catch (err) {
    if (err instanceof JsoncParseError) return { ok: false, error: err.message }
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

function nodeToPlain(node: JsoncNode): unknown {
  if (node.kind === 'object') {
    const o: Record<string, unknown> = {}
    for (const e of node.entries) o[e.key] = nodeToPlain(e.value)
    return o
  }
  if (node.kind === 'array') return node.items.map(nodeToPlain)
  return node.value
}

/** 解析 JSONC 文本为普通 JS 值（不保留位置）；失败返回 `{ok:false,error}`（错误带行列号） */
export function parseJsonc(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const t = parseTree(text)
  if (!t.ok) return t
  return { ok: true, value: nodeToPlain(t.root) }
}

/** 仅检查 JSONC 语法（编辑器实时提示用） */
export function checkTaskJsonSyntax(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  return parseJsonc(text)
}

/** 取顶层字符串字段（保留注释；读取失败/不是字符串返回 undefined） */
export function getTopLevelString(text: string, key: string): string | undefined {
  const t = parseTree(text)
  if (!t.ok || t.root.kind !== 'object') return undefined
  const entry = findEntry(t.root, key)
  if (!entry || entry.value.kind !== 'string') return undefined
  return String(entry.value.value)
}

/** 顶层字段名（任务名） */
export function getTaskNameFromText(text: string): string | undefined {
  return getTopLevelString(text, 'name')
}

// ────────────────────────────────────────────────────────────────
// 2. 保留注释的文本级编辑
// ────────────────────────────────────────────────────────────────

function findEntry(obj: JsoncObjectNode, key: string): JsoncObjectNode['entries'][number] | undefined {
  // 重复键按「后者生效」（与 JSON.parse 一致）
  for (let k = obj.entries.length - 1; k >= 0; k--) {
    if (obj.entries[k].key === key) return obj.entries[k]
  }
  return undefined
}

function getPropString(obj: JsoncObjectNode, key: string): string | undefined {
  const e = findEntry(obj, key)
  if (!e || e.value.kind !== 'string') return undefined
  return String(e.value.value)
}

function arrayStrings(node: JsoncNode | undefined): string[] {
  if (!node || node.kind !== 'array') return []
  return node.items.filter((x): x is JsoncScalarNode => x.kind === 'string').map((x) => String(x.value))
}

function lineIndentAt(text: string, pos: number): string {
  const lineStart = text.lastIndexOf('\n', pos - 1) + 1
  const prefix = text.slice(lineStart, pos)
  return /^[ \t]*$/.test(prefix) ? prefix : ''
}

interface TextEdit {
  pos: number
  insert: string
}

function applyTextEdits(text: string, edits: TextEdit[]): string {
  const sorted = edits.slice().sort((a, b) => b.pos - a.pos)
  let out = text
  for (const e of sorted) out = out.slice(0, e.pos) + e.insert + out.slice(e.pos)
  return out
}

/** 在对象里加一个原始值字段（保留其他内容） */
function addRawFieldToObject(text: string, obj: JsoncObjectNode, key: string, rawValue: string): TextEdit {
  const multiline = text.slice(obj.start, obj.end).includes('\n')
  const closingIndent = lineIndentAt(text, obj.end)
  if (obj.entries.length === 0) {
    // 空对象（可能含注释）：在 { 后插入；`{ // c\n}` → `{"k": v // c\n}` 依然合法
    return { pos: obj.start + 1, insert: `"${key}": ${rawValue}` }
  }
  const last = obj.entries[obj.entries.length - 1]
  if (!multiline) return { pos: last.value.end, insert: `, "${key}": ${rawValue}` }
  const indent = lineIndentAt(text, last.keyStart) || `${closingIndent}  `
  return { pos: last.value.end, insert: `,\n${indent}"${key}": ${rawValue}` }
}

/** 往数组尾部追加若干字符串（保留注释/缩进） */
function addStringsToArray(text: string, arr: JsoncArrayNode, values: string[]): TextEdit {
  const literals = values.map((v) => JSON.stringify(v))
  if (arr.items.length === 0) {
    // 空数组：`[]` → `["a"]`；带注释/换行的 `[ // c\n]` → `["a" // c\n]` 依然合法
    return { pos: arr.start + 1, insert: literals.join(', ') }
  }
  const last = arr.items[arr.items.length - 1]
  const multiline = text.slice(arr.start, arr.end).includes('\n')
  if (!multiline) return { pos: last.end, insert: `, ${literals.join(', ')}` }
  const closingIndent = lineIndentAt(text, arr.end)
  const indent = lineIndentAt(text, last.start) || `${closingIndent}  `
  return { pos: last.end, insert: `,\n${indent}${literals.join(`,\n${indent}`)}` }
}

// ────────────────────────────────────────────────────────────────
// 3. 上传文件插入目标分析 + 插入
// ────────────────────────────────────────────────────────────────

export interface UploadTarget {
  /** 'top' 或 'stage:<index>' */
  value: string
  label: string
  kind: 'top' | 'stage'
  stageIndex?: number
  /** 该目标当前 uploads 里的路径 */
  uploads: string[]
}

export interface UploadAnalysis {
  ok: boolean
  error?: string
  hasStages: boolean
  targets: UploadTarget[]
  /** 提示（引用阶段不可选、跳过的阶段等） */
  note?: string
}

/**
 * 分析当前文本可把文件插到哪些 `uploads`：
 *   - 没有 `stages` → 顶层 `uploads`（单阶段旧写法）；
 *   - 有 `stages` → 仅**内联阶段**可选（`{task:...}` 引用阶段不可选）。
 */
export function analyzeUploadTargets(text: string): UploadAnalysis {
  const t = parseTree(text)
  if (!t.ok) return { ok: false, error: t.error, hasStages: false, targets: [] }
  const root = t.root
  if (root.kind !== 'object') {
    return { ok: false, error: '任务文件最外层必须是对象 { ... }', hasStages: false, targets: [] }
  }
  const stagesEntry = findEntry(root, 'stages')
  if (stagesEntry) {
    if (stagesEntry.value.kind !== 'array') {
      return { ok: false, error: '"stages" 必须是数组（每个元素是一个阶段对象）', hasStages: true, targets: [] }
    }
    const targets: UploadTarget[] = []
    const problems: string[] = []
    let refCount = 0
    stagesEntry.value.items.forEach((item, idx) => {
      if (item.kind !== 'object') {
        problems.push(`阶段 ${idx + 1} 不是对象`)
        return
      }
      const refTask = (getPropString(item, 'task') ?? '').trim()
      if (refTask) {
        refCount++
        return
      }
      const name = (getPropString(item, 'name') ?? '').trim() || '未命名'
      const profile = (getPropString(item, 'profile') ?? getPropString(root, 'profile') ?? '').trim()
      const uploadsEntry = findEntry(item, 'uploads')
      if (uploadsEntry && uploadsEntry.value.kind !== 'array') {
        problems.push(`阶段 ${idx + 1}「${name}」的 uploads 不是数组`)
        return
      }
      targets.push({
        value: `stage:${idx}`,
        label: `阶段 ${idx + 1}「${name}」${profile ? `（${profile}）` : ''}`,
        kind: 'stage',
        stageIndex: idx,
        uploads: arrayStrings(uploadsEntry?.value)
      })
    })
    if (targets.length === 0) {
      return {
        ok: true,
        hasStages: true,
        targets: [],
        note:
          refCount > 0
            ? '这个任务的阶段全是引用其他任务（task）的引用阶段 —— 请到被引用的任务里加文件（引用阶段不能直接加）'
            : '没有可插入 uploads 的内联阶段'
      }
    }
    return { ok: true, hasStages: true, targets, note: problems.length > 0 ? problems.join('；') : undefined }
  }
  const uploadsEntry = findEntry(root, 'uploads')
  if (uploadsEntry && uploadsEntry.value.kind !== 'array') {
    return {
      ok: false,
      error: '"uploads" 必须是字符串数组（例如 ["C:\\\\path\\\\to\\\\file"]），请先修正文本',
      hasStages: false,
      targets: []
    }
  }
  return {
    ok: true,
    hasStages: false,
    targets: [
      {
        value: 'top',
        label: '顶层 uploads（单阶段任务）',
        kind: 'top',
        uploads: arrayStrings(uploadsEntry?.value)
      }
    ]
  }
}

export interface InsertUploadsResult {
  ok: boolean
  text?: string
  error?: string
  /** 新加入的路径数 */
  added: number
  /** 已存在（去重跳过）的路径数 */
  existed: number
}

/**
 * 把本地文件路径插入任务文本的 `uploads`（保留注释/格式）：
 *   - targetValue='top' → 顶层 uploads（仅单阶段写法；写了 stages 的任务顶层 uploads 不生效，拒绝）；
 *   - targetValue='stage:<i>' → 该内联阶段的 uploads（引用阶段拒绝）。
 * 已存在的路径自动去重。
 */
export function insertUploadsIntoTaskText(
  text: string,
  filePaths: string[],
  targetValue: string
): InsertUploadsResult {
  const t = parseTree(text)
  if (!t.ok) return { ok: false, error: t.error, added: 0, existed: 0 }
  const root = t.root
  if (root.kind !== 'object') {
    return { ok: false, error: '任务文件最外层必须是对象 { ... }', added: 0, existed: 0 }
  }
  let obj: JsoncObjectNode = root
  if (targetValue === 'top') {
    if (findEntry(root, 'stages')) {
      return {
        ok: false,
        error: '任务使用了 stages 多阶段写法：顶层 uploads 不生效，请选择具体阶段再插入',
        added: 0,
        existed: 0
      }
    }
  } else if (targetValue.startsWith('stage:')) {
    const idx = Number(targetValue.slice('stage:'.length))
    const stagesEntry = findEntry(root, 'stages')
    if (!stagesEntry || stagesEntry.value.kind !== 'array') {
      return { ok: false, error: '任务里没有 stages 数组，无法按阶段插入', added: 0, existed: 0 }
    }
    const item = stagesEntry.value.items[idx]
    if (!item || item.kind !== 'object') {
      return { ok: false, error: `阶段 ${Number.isInteger(idx) ? idx + 1 : '?'} 不存在或不是对象`, added: 0, existed: 0 }
    }
    if ((getPropString(item, 'task') ?? '').trim()) {
      return {
        ok: false,
        error: `阶段 ${idx + 1} 是引用其他任务（task）的引用阶段，不能直接加文件 —— 请到被引用的任务里加`,
        added: 0,
        existed: 0
      }
    }
    obj = item
  } else {
    return { ok: false, error: '未知的插入目标', added: 0, existed: 0 }
  }

  const uploadsEntry = findEntry(obj, 'uploads')
  if (uploadsEntry && uploadsEntry.value.kind !== 'array') {
    return { ok: false, error: '"uploads" 必须是字符串数组，请先修正文本后再插入', added: 0, existed: 0 }
  }
  const existing = uploadsEntry ? arrayStrings(uploadsEntry.value) : []
  const seen = new Set(existing)
  const added: string[] = []
  let existed = 0
  for (const raw of filePaths) {
    const p = String(raw ?? '').trim()
    if (!p) continue
    if (seen.has(p)) {
      existed++
      continue
    }
    seen.add(p)
    added.push(p)
  }
  if (added.length === 0) return { ok: true, text, added: 0, existed }

  if (uploadsEntry) {
    if (uploadsEntry.value.kind !== 'array') {
      return { ok: false, error: '"uploads" 必须是字符串数组，请先修正文本后再插入', added: 0, existed: 0 }
    }
    return {
      ok: true,
      text: applyTextEdits(text, [addStringsToArray(text, uploadsEntry.value, added)]),
      added: added.length,
      existed
    }
  }
  const arrRaw = `[${added.map((p) => JSON.stringify(p)).join(', ')}]`
  return {
    ok: true,
    text: applyTextEdits(text, [addRawFieldToObject(text, obj, 'uploads', arrRaw)]),
    added: added.length,
    existed
  }
}

/** 把顶层字符串字段改成新值（保留注释/格式）；没有该字段就补一个 */
export function setTopLevelString(text: string, key: string, value: string): { ok: boolean; text?: string; error?: string } {
  const t = parseTree(text)
  if (!t.ok) return { ok: false, error: t.error }
  const root = t.root
  if (root.kind !== 'object') return { ok: false, error: '任务文件最外层必须是对象 { ... }' }
  const literal = JSON.stringify(String(value))
  const entry = findEntry(root, key)
  if (entry) {
    return { ok: true, text: text.slice(0, entry.value.start) + literal + text.slice(entry.value.end) }
  }
  return { ok: true, text: applyTextEdits(text, [addRawFieldToObject(text, root, key, literal)]) }
}

// ────────────────────────────────────────────────────────────────
// 4. 旧 localStorage 任务 → 共享任务（单阶段 JSON）迁移计划
// ────────────────────────────────────────────────────────────────

/** 合法任务 id 规则（与契约 §4.1 一致）：字母、数字、下划线、短横线、中文 */
export const TASK_ID_RE = /^[A-Za-z0-9_\-\u4e00-\u9fa5]+$/

export function isValidTaskId(id: string): boolean {
  return TASK_ID_RE.test(String(id ?? '').trim())
}

/** 清洗成合法 id（非法字符换成 `-`，首尾 `-` 去掉）；清洗完为空返回 '' */
export function sanitizeTaskId(raw: string): string {
  const s = String(raw ?? '')
    .trim()
    .replace(/[^A-Za-z0-9_\-\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return s
}

/** 生成不冲突的任务 id：`base` 已被占用时依次尝试 `base-2`、`base-3`… */
export function uniqueTaskId(base: string, taken: Iterable<string>): string {
  const set = new Set<string>(taken)
  const root = sanitizeTaskId(base) || `task-${Date.now().toString(36)}`
  if (!set.has(root)) return root
  for (let i = 2; i < 10000; i++) {
    const cand = `${root}-${i}`
    if (!set.has(cand)) return cand
  }
  return `${root}-${Date.now().toString(36)}`
}

/** 旧任务的命令字段是多行字符串；共享任务按「一行一条」数组存（与扩展 normalizeCommands 一致：去空白行） */
export function splitCommandLines(v: string | undefined | null): string[] {
  return String(v ?? '')
    .split(/\r\n|\r|\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
}

export interface LegacyDeployTaskLike {
  id?: string
  name?: string
  profileId?: string
  hosts?: string[]
  uploads?: string[]
  preCommand?: string
  script?: string
  userChoice?: string
}

/** 旧 localStorage 任务（DeployTask）→ 共享任务单阶段 JSON 对象 */
export function legacyTaskToTaskObject(task: LegacyDeployTaskLike, profileName: string): Record<string, unknown> {
  const name = String(task.name ?? '').trim() || '（未命名任务）'
  const hosts = Array.isArray(task.hosts)
    ? task.hosts.map((h) => String(h).trim()).filter((h) => h.length > 0)
    : []
  const uploads = Array.isArray(task.uploads)
    ? task.uploads.filter((u): u is string => typeof u === 'string' && u.trim().length > 0).map((u) => u.trim())
    : []
  return {
    name,
    profile: profileName,
    hosts,
    uploads,
    preCommand: splitCommandLines(task.preCommand),
    script: splitCommandLines(task.script),
    userChoice: typeof task.userChoice === 'string' && task.userChoice !== '' ? task.userChoice : '1'
  }
}

/** 旧任务 → 单阶段任务文本（2 空格缩进 JSON + 末尾换行；不带注释头，共享目录里 JSONC 仍可读） */
export function legacyTaskToText(task: LegacyDeployTaskLike, profileName: string): string {
  return `${JSON.stringify(legacyTaskToTaskObject(task, profileName), null, 2)}\n`
}

export interface LegacyMigrationItem {
  /** 旧任务（原 localStorage 项） */
  legacy: LegacyDeployTaskLike
  /** 匹配到的档案名 */
  profileName: string
  /** 新任务 id（唯一） */
  id: string
  /** 新任务文本 */
  text: string
  /** 任务显示名 */
  name: string
}

export interface LegacyMigrationSkipped {
  name: string
  reason: string
}

export interface LegacyMigrationPlan {
  items: LegacyMigrationItem[]
  skipped: LegacyMigrationSkipped[]
}

/**
 * 纯计划：把旧 localStorage 任务按**档案名**匹配当前档案列表，生成待保存的共享任务。
 *   - 档案找不到 → skipped（原因写清楚，保留在旧数据里等用户修好档案再重试）；
 *   - id 沿用旧 id（合法时），与已有/已分配冲突时加 `-2` 后缀，绝不覆盖已有共享任务。
 */
export function planLegacyMigration(
  legacyTasks: LegacyDeployTaskLike[],
  profiles: Array<{ id?: string; name?: string }>,
  existingIds: Iterable<string>
): LegacyMigrationPlan {
  const taken = new Set<string>(existingIds)
  const items: LegacyMigrationItem[] = []
  const skipped: LegacyMigrationSkipped[] = []
  for (const task of legacyTasks) {
    const oldName = String(task.name ?? '').trim() || '（未命名任务）'
    const wanted = String(task.profileId ?? '').trim()
    const profile = profiles.find((p) => {
      const pn = String(p.name ?? '').trim()
      const pid = String(p.id ?? '').trim()
      return wanted !== '' && (pn === wanted || pid === wanted)
    })
    if (!profile || !String(profile.name ?? '').trim()) {
      skipped.push({
        name: oldName,
        reason: wanted ? `找不到档案「${wanted}」` : '旧任务没有记录所属档案'
      })
      continue
    }
    const profileName = String(profile.name ?? '').trim()
    const rawId = String(task.id ?? '').trim()
    const base = rawId && isValidTaskId(rawId) ? rawId : sanitizeTaskId(oldName) || 'task'
    const id = uniqueTaskId(base, taken)
    taken.add(id)
    items.push({
      legacy: task,
      profileName,
      id,
      text: legacyTaskToText(task, profileName),
      name: oldName
    })
  }
  return { items, skipped }
}

/** 供迁移调用方做类型标注：旧 localStorage 数据就是 DeployTask[] */
export type LegacyDeployTask = DeployTask
