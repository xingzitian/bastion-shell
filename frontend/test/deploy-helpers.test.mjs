// 0.9.8 桌面 React 侧关键纯函数的轻量单测（node --test；直接 import src/lib/*.ts —— Node 22 原生类型剥离）。
//
// 覆盖：
//   - 部署任务 JSONC 解析（注释/尾逗号/错误行列号）；
//   - 插入 uploads（保留注释/格式、顶层 vs 内联阶段、引用阶段拒绝、去重、补字段）；
//   - 顶层 name/profile 同步；
//   - 旧 localStorage 任务 → 共享任务迁移计划（按档案名匹配、跳过、id 冲突加后缀）；
//   - 部署运行结束判定 / 高危命中可读化 / 轮询状态机；
//   - 报告 postMessage 协议与 srcDoc 兜底变量注入；
//   - 监控/传输格式化与阈值分级。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  analyzeUploadTargets,
  checkTaskJsonSyntax,
  getTaskNameFromText,
  insertUploadsIntoTaskText,
  isValidTaskId,
  legacyTaskToTaskObject,
  legacyTaskToText,
  planLegacyMigration,
  sanitizeTaskId,
  setTopLevelString,
  uniqueTaskId
} from '../src/lib/deployEditor.ts'
import { describeDangerousHit, resolveDeployOutcome, trackDeployRun } from '../src/lib/deployRun.ts'
import {
  MONITOR_THRESHOLDS,
  formatBytes,
  formatDuration,
  formatElapsed,
  formatMB,
  formatPct,
  formatRate,
  formatTime,
  severityLevel,
  toMillis,
  transferMethodLabel
} from '../src/lib/format.ts'
import { parseDeployReportMessage, prepareReportSrcDoc } from '../src/lib/reportHtml.ts'

// ───────────────────────── JSONC 解析 ─────────────────────────

test('JSONC：注释、尾逗号、多行字符串转义都能解析', () => {
  const text = `// 头注释
{
  /* 块注释 */
  "name": "部署 dcgm", // 行尾注释
  "profile": "测试机",
  "hosts": ["10.0.0.1", "10.0.0.2",],
  "uploads": [],
  "script": ["echo \\"hi\\"", "cd /tmp"],
  "n": -1.5e2,
  "ok": true,
  "none": null, // 尾逗号
}
`
  const r = checkTaskJsonSyntax(text)
  assert.equal(r.ok, true, r.ok ? '' : r.error)
  assert.equal(r.value.name, '部署 dcgm')
  assert.equal(r.value.profile, '测试机')
  assert.deepEqual(r.value.hosts, ['10.0.0.1', '10.0.0.2'])
  assert.deepEqual(r.value.script, ['echo "hi"', 'cd /tmp'])
  assert.equal(r.value.n, -150)
  assert.equal(r.value.ok, true)
  assert.equal(r.value.none, null)
})

test('JSONC：语法错误带行列号；空文本 / 多余内容 / 字符串内换行都报错', () => {
  const bad1 = checkTaskJsonSyntax('{\n  "name": "x"\n  "profile": "y"\n}')
  assert.equal(bad1.ok, false)
  assert.match(bad1.error, /第 3 行/)
  assert.match(bad1.error, /逗号|}/)

  const empty = checkTaskJsonSyntax('   // 只有注释\n')
  assert.equal(empty.ok, false)

  const extra = checkTaskJsonSyntax('{"a":1} {"b":2}')
  assert.equal(extra.ok, false)
  assert.match(extra.error, /多余内容/)

  const newlineInString = checkTaskJsonSyntax('{"a": "line1\nline2"}')
  assert.equal(newlineInString.ok, false)
  assert.match(newlineInString.error, /换行/)

  const unclosed = checkTaskJsonSyntax('{"a": [1, 2}')
  assert.equal(unclosed.ok, false)
})

test('顶层 name / profile 读取（带注释）', () => {
  const text = '// c\n{\n  "name": "任务A",\n  "profile": "档案A"\n}\n'
  assert.equal(getTaskNameFromText(text), '任务A')
  const r = setTopLevelString(text, 'name', '任务 B')
  assert.equal(r.ok, true)
  assert.match(r.text, /"name": "任务 B"/)
  assert.match(r.text, /\/\/ c/) // 注释保留
  assert.match(r.text, /"profile": "档案A"/)
  assert.equal(getTaskNameFromText(r.text), '任务 B')
})

test('顶层缺字段时 setTopLevelString 会补上（多行/单行/空对象）', () => {
  const multi = '{\n  "name": "A"\n}\n'
  const r1 = setTopLevelString(multi, 'profile', 'P')
  assert.equal(r1.ok, true)
  assert.equal(r1.text, '{\n  "name": "A",\n  "profile": "P"\n}\n')

  const single = '{"name": "A"}'
  const r2 = setTopLevelString(single, 'profile', 'P')
  assert.equal(r2.text, '{"name": "A", "profile": "P"}')

  const emptyObj = '{ // 只有注释\n}'
  const r3 = setTopLevelString(emptyObj, 'name', 'X')
  assert.equal(r3.ok, true)
  assert.equal(checkTaskJsonSyntax(r3.text).ok, true)
  assert.equal(getTaskNameFromText(r3.text), 'X')

  const trailing = '{\n  "name": "A",\n}'
  const r4 = setTopLevelString(trailing, 'profile', 'P')
  assert.equal(r4.ok, true)
  assert.equal(checkTaskJsonSyntax(r4.text).ok, true)
  const v = checkTaskJsonSyntax(r4.text).value
  assert.equal(v.name, 'A')
  assert.equal(v.profile, 'P')
})

// ───────────────────────── 上传文件插入 ─────────────────────────

test('analyzeUploadTargets：单阶段 → 顶层；多阶段 → 只列内联阶段（引用阶段不可选）', () => {
  const single = '{\n  "name": "A",\n  "profile": "P",\n  "uploads": ["C:\\\\a.txt"]\n}\n'
  const a1 = analyzeUploadTargets(single)
  assert.equal(a1.ok, true)
  assert.equal(a1.hasStages, false)
  assert.equal(a1.targets.length, 1)
  assert.equal(a1.targets[0].value, 'top')
  assert.deepEqual(a1.targets[0].uploads, ['C:\\a.txt'])

  const multi = `{
  "name": "多阶段",
  "stages": [
    { "name": "准备", "profile": "A",
      "uploads": ["C:\\\\a.txt"] },
    { "name": "调用", "task": "另一个任务" },
    { "profile": "B", "script": ["echo b"] }
  ]
}`
  const a2 = analyzeUploadTargets(multi)
  assert.equal(a2.ok, true)
  assert.equal(a2.hasStages, true)
  assert.deepEqual(
    a2.targets.map((t) => t.value),
    ['stage:0', 'stage:2']
  )
  assert.match(a2.targets[0].label, /阶段 1「准备」（A）/)
  assert.match(a2.targets[1].label, /阶段 3「未命名」（B）/)
  assert.deepEqual(a2.targets[0].uploads, ['C:\\a.txt'])

  const allRef = '{"stages":[{"name":"x","task":"t"},{"task":"t2"}]}'
  const a3 = analyzeUploadTargets(allRef)
  assert.equal(a3.ok, true)
  assert.equal(a3.targets.length, 0)
  assert.match(a3.note, /引用/)

  const bad = analyzeUploadTargets('{"name": "x"')
  assert.equal(bad.ok, false)
  assert.ok(bad.error)
})

test('插入 uploads：顶层空数组成对追加、去重、保留注释与格式', () => {
  const text = `// 任务头注释
{
  "name": "A",
  "profile": "P",
  "uploads": [], // 上传列表
  "script": ["echo done"] // 尾注释
}
`
  const r1 = insertUploadsIntoTaskText(text, ['C:\\tmp\\a b.txt'], 'top')
  assert.equal(r1.ok, true, r1.error || '')
  assert.equal(r1.added, 1)
  assert.equal(r1.existed, 0)
  assert.ok(r1.text.includes('"uploads": ["C:\\\\tmp\\\\a b.txt"]'))
  assert.ok(r1.text.includes('// 任务头注释'))
  assert.ok(r1.text.includes('// 上传列表'))
  assert.ok(r1.text.includes('// 尾注释'))
  assert.equal(checkTaskJsonSyntax(r1.text).ok, true)
  assert.deepEqual(checkTaskJsonSyntax(r1.text).value.uploads, ['C:\\tmp\\a b.txt'])

  // 再插一次同一个文件：不重复
  const r2 = insertUploadsIntoTaskText(r1.text, ['C:\\tmp\\a b.txt'], 'top')
  assert.equal(r2.ok, true)
  assert.equal(r2.added, 0)
  assert.equal(r2.existed, 1)
  assert.equal(r2.text, r1.text)

  // 追加第二个文件：原有元素保留并追加
  const r3 = insertUploadsIntoTaskText(r1.text, ['C:\\tmp\\c.txt', 'C:\\tmp\\a b.txt'], 'top')
  assert.equal(r3.ok, true)
  assert.equal(r3.added, 1)
  assert.equal(r3.existed, 1)
  assert.deepEqual(checkTaskJsonSyntax(r3.text).value.uploads, ['C:\\tmp\\a b.txt', 'C:\\tmp\\c.txt'])
})

test('插入 uploads：多行 uploads 按缩进换行追加；缺 uploads 字段时补字段', () => {
  const multiLine = `{
  "name": "A",
  "uploads": [
    "C:\\\\a.txt"
  ],
  "script": ["echo done"]
}
`
  const r1 = insertUploadsIntoTaskText(multiLine, ['C:\\b.txt'], 'top')
  assert.equal(r1.ok, true, r1.error || '')
  assert.ok(r1.text.includes('"C:\\\\a.txt",\n    "C:\\\\b.txt"'), r1.text)
  assert.equal(checkTaskJsonSyntax(r1.text).ok, true)

  const noUploads = `// 注释
{
  "name": "A",
  "profile": "P",
  "script": ["echo 1"]
}
`
  const r2 = insertUploadsIntoTaskText(noUploads, ['C:\\x.txt'], 'top')
  assert.equal(r2.ok, true, r2.error || '')
  assert.ok(r2.text.includes('// 注释'))
  const v = checkTaskJsonSyntax(r2.text).value
  assert.deepEqual(v.uploads, ['C:\\x.txt'])
  assert.deepEqual(v.script, ['echo 1'])

  // 空对象补 uploads
  const empty = '{}'
  const r3 = insertUploadsIntoTaskText(empty, ['C:\\y.txt'], 'top')
  assert.equal(r3.ok, true)
  assert.deepEqual(checkTaskJsonSyntax(r3.text).value.uploads, ['C:\\y.txt'])
})

test('插入 uploads：多阶段时插到指定内联阶段；引用阶段/顶层/不存在的阶段被拒绝', () => {
  const text = `{
  "name": "多阶段",
  "stages": [
    { "name": "一", "profile": "A", "uploads": ["C:\\\\a.txt"] },
    { "name": "引用", "task": "别的任务" },
    { "name": "三", "profile": "B" }
  ]
}`
  const r1 = insertUploadsIntoTaskText(text, ['C:\\b.txt'], 'stage:0')
  assert.equal(r1.ok, true, r1.error || '')
  assert.equal(r1.added, 1)
  const v1 = checkTaskJsonSyntax(r1.text).value
  assert.deepEqual(v1.stages[0].uploads, ['C:\\a.txt', 'C:\\b.txt'])
  assert.equal(v1.stages[2].uploads, undefined)

  // 阶段 3 原来没有 uploads → 补字段；不碰其他阶段
  const r2 = insertUploadsIntoTaskText(text, ['C:\\c.txt'], 'stage:2')
  assert.equal(r2.ok, true, r2.error || '')
  const v2 = checkTaskJsonSyntax(r2.text).value
  assert.deepEqual(v2.stages[2].uploads, ['C:\\c.txt'])
  assert.deepEqual(v2.stages[0].uploads, ['C:\\a.txt'])

  // 引用阶段不能加
  const r3 = insertUploadsIntoTaskText(text, ['C:\\d.txt'], 'stage:1')
  assert.equal(r3.ok, false)
  assert.match(r3.error, /引用/)

  // 写了 stages 时顶层 uploads 不生效 → 拒绝
  const r4 = insertUploadsIntoTaskText(text, ['C:\\d.txt'], 'top')
  assert.equal(r4.ok, false)
  assert.match(r4.error, /stages/)

  // 阶段不存在
  const r5 = insertUploadsIntoTaskText(text, ['C:\\d.txt'], 'stage:9')
  assert.equal(r5.ok, false)

  // 语法错误 / 未知目标
  assert.equal(insertUploadsIntoTaskText('{bad', ['C:\\d.txt'], 'top').ok, false)
  assert.equal(insertUploadsIntoTaskText(text, ['C:\\d.txt'], 'nope').ok, false)
})

test('插入 uploads：uploads 不是数组时报错（不硬改文本）', () => {
  const text = '{"name":"A","uploads":"C:\\\\a.txt"}'
  const a = analyzeUploadTargets(text)
  assert.equal(a.ok, false)
  assert.match(a.error, /字符串数组/)
  const r = insertUploadsIntoTaskText(text, ['C:\\b.txt'], 'top')
  assert.equal(r.ok, false)
})

// ───────────────────────── 旧任务迁移计划 ─────────────────────────

test('validTaskId / sanitizeTaskId / uniqueTaskId', () => {
  assert.equal(isValidTaskId('deploy-abc_1-中文'), true)
  assert.equal(isValidTaskId('a b'), false)
  assert.equal(isValidTaskId('a/b'), false)
  assert.equal(isValidTaskId(''), false)
  assert.equal(sanitizeTaskId('a b/c'), 'a-b-c')
  assert.equal(sanitizeTaskId('///'), '')
  assert.equal(uniqueTaskId('deploy-1', []), 'deploy-1')
  assert.equal(uniqueTaskId('deploy-1', ['deploy-1']), 'deploy-1-2')
  assert.equal(uniqueTaskId('deploy-1', ['deploy-1', 'deploy-1-2']), 'deploy-1-3')
})

test('旧 localStorage 任务 → 单阶段 JSON：按行拆命令、保留 hosts/uploads/userChoice', () => {
  const old = {
    id: 'deploy-old1',
    name: '老任务',
    profileId: '生产堡垒机',
    hosts: ['10.0.0.1', ' 10.0.0.2 ', ''],
    uploads: ['C:\\a.txt', ''],
    preCommand: 'sudo -i\ncd /etc\n\n',
    script: 'echo 1\r\necho 2',
    userChoice: '2'
  }
  const obj = legacyTaskToTaskObject(old, '生产堡垒机')
  assert.deepEqual(obj, {
    name: '老任务',
    profile: '生产堡垒机',
    hosts: ['10.0.0.1', '10.0.0.2'],
    uploads: ['C:\\a.txt'],
    preCommand: ['sudo -i', 'cd /etc'],
    script: ['echo 1', 'echo 2'],
    userChoice: '2'
  })
  const text = legacyTaskToText(old, '生产堡垒机')
  assert.equal(checkTaskJsonSyntax(text).ok, true)
  assert.deepEqual(checkTaskJsonSyntax(text).value, obj)
})

test('迁移计划：按档案名匹配；找不到档案跳过；id 冲突加后缀；不覆盖已有任务', () => {
  const legacy = [
    { id: 'deploy-1', name: '任务1', profileId: 'A', hosts: ['1.1.1.1'], uploads: [], preCommand: '', script: 'echo 1', userChoice: '1' },
    { id: 'deploy-2', name: '任务2', profileId: '不存在', hosts: ['2.2.2.2'], uploads: [], preCommand: '', script: '', userChoice: '1' },
    { id: 'deploy-3', name: '任务3', profileId: 'B', hosts: [], uploads: ['C:\\x'], preCommand: 'cd /tmp', script: '', userChoice: '' },
    { id: '非法 id', name: '任务 4', profileId: 'A', hosts: [], uploads: [], preCommand: '', script: '', userChoice: '1' }
  ]
  const profiles = [
    { id: 'A', name: 'A' },
    { id: 'B', name: 'B' }
  ]
  const plan = planLegacyMigration(legacy, profiles, ['deploy-1'])
  assert.equal(plan.skipped.length, 1)
  assert.equal(plan.skipped[0].name, '任务2')
  assert.match(plan.skipped[0].reason, /不存在/)
  assert.equal(plan.items.length, 3)
  // deploy-1 已存在 → deploy-1-2
  assert.equal(plan.items[0].id, 'deploy-1-2')
  assert.equal(plan.items[0].profileName, 'A')
  assert.deepEqual(checkTaskJsonSyntax(plan.items[0].text).value.script, ['echo 1'])
  // deploy-3 保留原 id；userChoice 空 → 默认 "1"
  assert.equal(plan.items[1].id, 'deploy-3')
  assert.equal(plan.items[1].profileName, 'B')
  assert.equal(checkTaskJsonSyntax(plan.items[1].text).value.userChoice, '1')
  // 非法 id → 按任务名清洗成合法 id（「任务 4」→「任务-4」）
  assert.equal(plan.items[2].id, '任务-4')
  assert.equal(isValidTaskId(plan.items[2].id), true)
  // 两个 item 的 id 互不重复、且都避开 existingIds
  const ids = plan.items.map((x) => x.id)
  assert.equal(new Set(ids).size, ids.length)
  assert.ok(!ids.includes('deploy-1'))
  // 旧数据本身没被修改
  assert.equal(legacy.length, 4)
})

// ───────────────────────── 部署运行：结束判定 / 高危 / 轮询 ─────────────────────────

test('describeDangerousHit：T3 的 {stage,stageName,label,hits:[{why,matched}],detail} 可读化', () => {
  const d = describeDangerousHit({
    stage: 1,
    stageName: '清理',
    label: '阶段 1「清理」· 脚本',
    hits: [{ id: 'rm-rf', why: '删除根目录或家目录', matched: 'rm -rf /' }],
    detail: '危险：删除根目录或家目录（命中 rm -rf /）'
  })
  assert.equal(d.title, '阶段 1「清理」· 脚本')
  assert.deepEqual(d.lines, ['· 删除根目录或家目录 —— 命中 `rm -rf /`'])

  // 纯字符串 / 只有 detail 的兼容
  const d2 = describeDangerousHit({ stage: 2, hits: ['reboot 会重启'], detail: '' })
  assert.equal(d2.title, '阶段 2')
  assert.deepEqual(d2.lines, ['· reboot 会重启'])
  const d3 = describeDangerousHit({ stage: 3, detail: '· 第一行\n第二行' })
  assert.deepEqual(d3.lines, ['· 第一行', '· 第二行'])
  const d4 = describeDangerousHit({ stage: 1, hits: [{ why: '危险动作', matched: 'shutdown' }] })
  assert.deepEqual(d4.lines, ['· 危险动作 —— 命中 `shutdown`'])
})

test('resolveDeployOutcome：成功 / 失败 / 停止 / 错误 / 无 finished 时退回最新报告', async () => {
  const noReport = async () => ({ ok: false, error: '还没有部署报告' })
  assert.deepEqual(await resolveDeployOutcome({ at: 1, okCount: 2, total: 2, taskName: 'A', stopped: false }, noReport), {
    kind: 'success',
    okCount: 2,
    total: 2,
    taskName: 'A'
  })
  assert.equal(
    (await resolveDeployOutcome({ at: 1, okCount: 1, total: 2, taskName: 'A', stopped: false }, noReport)).kind,
    'failed'
  )
  assert.equal(
    (await resolveDeployOutcome({ at: 1, okCount: 1, total: 2, taskName: 'A', stopped: true }, noReport)).kind,
    'stopped'
  )
  assert.equal(
    (await resolveDeployOutcome({ at: 1, okCount: 0, total: 0, taskName: 'A', stopped: false, error: '写报告失败' }, noReport)).kind,
    'failed'
  )
  // finished 缺失 → 读最新报告
  const failedReport = async () => ({ ok: true, html: '<html></html>', name: 'A', okCount: 1, total: 2 })
  const r = await resolveDeployOutcome(null, failedReport)
  assert.equal(r.kind, 'failed')
  assert.equal(r.okCount, 1)
  assert.equal(r.total, 2)
  // 读不到报告 → unknown（不误报成功/失败）
  assert.equal((await resolveDeployOutcome(null, noReport)).kind, 'unknown')
  // 读报告抛错 → unknown
  assert.equal(
    (
      await resolveDeployOutcome(null, async () => {
        throw new Error('net down')
      })
    ).kind,
    'unknown'
  )
})

test('trackDeployRun：看到 running → running 变空 + finished → 回调一次 finished', async () => {
  const t0 = Date.now()
  const seq = [
    { ok: true, running: { taskId: 'a', taskName: '任务A', stageNo: 1, stageCount: 2, stageName: '一', currentHost: 'h1', done: 0, total: 2, startedAt: t0 } },
    { ok: true, running: { taskId: 'a', taskName: '任务A', stageNo: 1, stageCount: 2, stageName: '一', currentHost: 'h2', done: 1, total: 2, startedAt: t0 } },
    { ok: true, running: null, finished: { at: t0 + 500, ids: ['a'], okCount: 2, total: 2, taskName: '任务A', stopped: false } }
  ]
  let i = 0
  const seen = []
  const done = await new Promise((resolve) => {
    let calls = 0
    trackDeployRun({
      startedAt: t0,
      intervalMs: 2,
      initialDelayMs: 0,
      fetchStatus: async () => seq[Math.min(i++, seq.length - 1)],
      onRunning: (r) => {
        if (r) seen.push(r.currentHost)
      },
      onFinished: (fin) => {
        calls++
        resolve({ fin, calls })
      }
    })
  })
  assert.deepEqual(seen, ['h1', 'h2'])
  assert.equal(done.calls, 1)
  assert.equal(done.fin.okCount, 2)
  assert.equal(done.fin.total, 2)
  assert.equal(done.fin.stopped, false)
})

test('trackDeployRun：秒完成（没看到 running）→ 新鲜 finished 立刻采用；陈旧 finished 不采用', async () => {
  const t0 = Date.now()
  // 陈旧 finished（早于本次 startedAt 3s 以上）→ 不算本次结果，结束回调 fin=null
  let polls = 0
  const stale = await new Promise((resolve) => {
    trackDeployRun({
      startedAt: t0,
      intervalMs: 1,
      initialDelayMs: 0,
      fetchStatus: async () => {
        polls++
        return { ok: true, running: null, finished: { at: t0 - 60_000, okCount: 0, total: 1, taskName: '旧', stopped: false } }
      },
      onFinished: (fin, last) => resolve({ fin, last, polls })
    })
  })
  assert.equal(stale.fin, null)
  assert.equal(stale.last, null)
  assert.ok(stale.polls >= 4, '应空轮询 >= 4 次')

  // 新鲜 finished（本次运行秒完成）→ 直接采用
  let polls2 = 0
  const fresh = await new Promise((resolve) => {
    trackDeployRun({
      startedAt: t0,
      intervalMs: 1,
      initialDelayMs: 0,
      fetchStatus: async () => {
        polls2++
        return { ok: true, running: null, finished: { at: t0 + 100, okCount: 1, total: 1, taskName: '新', stopped: false } }
      },
      onFinished: (fin) => resolve({ fin, polls: polls2 })
    })
  })
  // finished.at 新鲜（本次秒完成）→ 第一次轮询就结束，不白等 4 轮
  assert.equal(fresh.polls, 1)
  assert.equal(fresh.fin.okCount, 1)
})

test('trackDeployRun：网络连续失败 5 次 → 结束并回调 null；取消函数可停掉后续回调', async () => {
  let fails = 0
  const r = await new Promise((resolve) => {
    trackDeployRun({
      intervalMs: 1,
      initialDelayMs: 0,
      fetchStatus: async () => {
        fails++
        throw new Error('offline')
      },
      onFinished: (fin) => resolve({ fin, fails })
    })
  })
  assert.equal(r.fin, null)
  assert.equal(r.fails, 5)

  let called = false
  let timerPolls = 0
  const cancel = trackDeployRun({
    intervalMs: 2,
    initialDelayMs: 2,
    fetchStatus: async () => {
      timerPolls++
      return { ok: true, running: null }
    },
    onFinished: () => {
      called = true
    }
  })
  cancel()
  await new Promise((r2) => setTimeout(r2, 20))
  assert.equal(called, false, '取消后不应再回调 onFinished')
})

// ───────────────────────── 报告 iframe 协议 / srcDoc ─────────────────────────

test('parseDeployReportMessage：只认 bastion-deploy-report + rerunHost + 非空 host', () => {
  assert.deepEqual(parseDeployReportMessage({ source: 'bastion-deploy-report', type: 'rerunHost', host: ' 10.0.0.1 ' }), {
    type: 'rerunHost',
    host: '10.0.0.1'
  })
  assert.equal(parseDeployReportMessage({ source: 'other', type: 'rerunHost', host: 'h' }), null)
  assert.equal(parseDeployReportMessage({ type: 'rerunHost', host: 'h' }), null)
  assert.equal(parseDeployReportMessage({ source: 'bastion-deploy-report', type: 'sendToAI' }), null)
  assert.equal(parseDeployReportMessage({ source: 'bastion-deploy-report', type: 'openMarkdown' }), null)
  assert.equal(parseDeployReportMessage({ source: 'bastion-deploy-report', type: 'rerunHost', host: '   ' }), null)
  assert.equal(parseDeployReportMessage(null), null)
  assert.equal(parseDeployReportMessage('x'), null)
})

test('prepareReportSrcDoc：仅在报告未定义 --vscode-foreground 时注入变量兜底，不改其余内容', () => {
  const html = '<html><head><meta charset="utf-8"><style>body{color:var(--vscode-foreground)}</style></head><body>hi</body></html>'
  const out = prepareReportSrcDoc(html)
  assert.ok(out.includes('--vscode-foreground: #d4d4d4'))
  assert.ok(out.indexOf('--vscode-foreground: #d4d4d4') < out.indexOf('</head>'))
  assert.ok(out.includes('<body>hi</body>'))
  assert.ok(out.includes('body{color:var(--vscode-foreground)}'))
  // 已自带变量定义 → 原样返回
  const withVars = '<html><head><style>:root{--vscode-foreground:#fff}</style></head><body></body></html>'
  assert.equal(prepareReportSrcDoc(withVars), withVars)
  // 没有 </head> / 空串 → 原样返回
  assert.equal(prepareReportSrcDoc(''), '')
  assert.equal(prepareReportSrcDoc('<body>x</body>'), '<body>x</body>')
})

// ───────────────────────── 格式化 / 监控阈值 ─────────────────────────

test('监控阈值分级：CPU 70 黄 / 85 红；内存 65 黄 / 70 红（与扩展一致）', () => {
  assert.deepEqual(MONITOR_THRESHOLDS, { cpuWarn: 70, cpuError: 85, memWarn: 65, memError: 70 })
  assert.equal(severityLevel(69.9, 70, 85), 'ok')
  assert.equal(severityLevel(70, 70, 85), 'warn')
  assert.equal(severityLevel(84.9, 70, 85), 'warn')
  assert.equal(severityLevel(85, 70, 85), 'error')
  assert.equal(severityLevel(undefined, 70, 85), 'ok')
  assert.equal(severityLevel(NaN, 70, 85), 'ok')
  assert.equal(severityLevel(65, 65, 70), 'warn')
  assert.equal(severityLevel(70, 65, 70), 'error')
})

test('大小 / 速率 / 百分比 / 时间 / 耗时格式化', () => {
  assert.equal(formatBytes(512), '512 B')
  assert.equal(formatBytes(1536), '1.5 KB')
  assert.equal(formatBytes(1024 * 1024), '1.0 MB')
  assert.equal(formatBytes(undefined), '—')
  assert.equal(formatMB(512.34), '512 MB')
  assert.equal(formatMB(99.46), '99.5 MB')
  assert.equal(formatMB(1023.9), '1024 MB')
  assert.equal(formatMB(1536), '1.5 GB')
  assert.equal(formatRate(0), '0 B/s')
  assert.equal(formatRate(2048), '2.0 KB/s')
  assert.equal(formatRate(undefined), '—')
  assert.equal(formatPct(12.34), '12.3%')
  assert.equal(formatPct(undefined), '…')
  assert.equal(formatPct(undefined, 1, '—'), '—')
  assert.equal(formatDuration(800), '800ms')
  assert.equal(formatDuration(1500), '1.5s')
  assert.equal(formatDuration(123000), '2m 03s')
  assert.equal(formatElapsed(0), '0:00')
  assert.equal(formatElapsed(65_000), '1:05')
  assert.equal(formatElapsed(3_665_000), '1:01:05')
  assert.equal(toMillis(1700000000000), 1700000000000)
  assert.equal(toMillis('1700000000000'), 1700000000000)
  assert.equal(Number.isNaN(toMillis('not-a-date')), true)
  assert.equal(Number.isNaN(toMillis(undefined)), true)
  assert.match(formatTime(1700000000000), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  assert.equal(formatTime(undefined), '—')
  assert.equal(transferMethodLabel('sftp'), 'SFTP')
  assert.match(transferMethodLabel('rz'), /rz/)
  assert.match(transferMethodLabel('sz'), /sz/)
  assert.match(transferMethodLabel(undefined), /ZMODEM/)
})
