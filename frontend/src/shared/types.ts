/** 主进程与渲染进程共享的 IPC 类型定义 */

export interface ConnectionProfile {
  id: string
  name: string
  host: string
  port: number
  username: string
  /** 是否已在本机加密保存密码（密文主进程持有，渲染层只拿此标志） */
  hasStoredPassword?: boolean
  /** 认证方式：password=密码(+MFA)；key=私钥（OpenSSH PEM）。缺省=password */
  authMethod?: 'password' | 'key'
  /** 私钥文件路径（authMethod='key' 时使用）；留空 = 走系统 SSH agent；填 .pub 路径也走 agent */
  privateKeyPath?: string
  /** 是否已在本机加密保存密钥口令 */
  hasStoredPassphrase?: boolean
  /** 连接模式：direct=直接 SSH；bastion=堡垒机（登录后过菜单选机）。缺省按 bastion 处理 */
  mode?: 'direct' | 'bastion'
  /**
   * 本地 SSH 代理（0.4.23+，与扩展共享 profiles.jsonc 的 `proxy` 字段）：
   *   ''        跟随全局 `--proxy` / 直连（默认）
   *   'direct'  强制直连（忽略全局代理）
   *   'socks5://127.0.0.1:7890' / 'http://127.0.0.1:7891'  经该代理连接
   */
  proxy?: string
}

export interface ConnectRequest {
  profile: ConnectionProfile
  /** 可选：密码快速通道（不持久化，仅保留在内存用于自动重连） */
  password?: string
  /** 使用本机加密保存的密码（主进程解密，密文不外传） */
  useStoredPassword?: boolean
  /** true=保存密码（本机加密）；false=清除已存密码 */
  savePassword?: boolean
  /** 认证方式（默认 password） */
  authMethod?: 'password' | 'key'
  /** 私钥文件路径（authMethod='key'） */
  privateKeyPath?: string
  /** 密钥口令（不持久化，仅保留在内存） */
  passphrase?: string
  /** 使用本机加密保存的密钥口令 */
  useStoredPassphrase?: boolean
  /** true=保存密钥口令；false=清除；undefined=不动 */
  savePassphrase?: boolean
  /** M1 仅支持 'menu'（堡垒机弹菜单）；'proxyjump' 预留 */
  bastionMode: 'menu' | 'proxyjump'
  /** 掉线自动重连（密码仅存内存，重连时只需重输 MFA） */
  autoReconnect?: boolean
}

export interface AuthPromptPayload {
  connectionId: string
  nonce: string
  name: string
  instructions: string
  prompt: string
  echo: boolean
}

export interface SessionRef {
  sessionId: string
  connectionId: string
}

/** 目录同步（rsync 传输桥）结果 */
export interface SyncResult {
  ok: boolean
  /** 远端 rsync 退出码（0 = 成功） */
  rc: number
  message: string
}

/** SSH 本地端口转发规则（档案级：每个档案独立一份） */
export interface PortForwardRule {
  id: string
  /** 所属档案 id（档案独立） */
  profileId: string
  /** 展示标签 */
  label: string
  /** 本地绑定地址：127.0.0.1 或 0.0.0.0 */
  localHost: string
  localPort: number
  /** 远端目标 host（服务器可达的任意地址） */
  remoteHost: string
  remotePort: number
  /** 连接建立后是否自动启动 */
  enabled: boolean
}

export type PortForwardStatus = 'idle' | 'listening' | 'error'

export interface PortForwardStatusPayload {
  ruleId: string
  status: PortForwardStatus
  message?: string
}

export interface DiagnoseResult {
  ok: boolean
  channelOpened: boolean
  receivedData: boolean
  bytesReceived: number
  message: string
}

export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'closed'

export interface ConnectionStatusPayload {
  connectionId: string
  status: ConnectionStatus
  reason?: string
  /** 自动重连时的尝试次数 */
  attempt?: number
}

export interface RestoredPayload {
  connectionId: string
  sessionCount: number
}

export interface SessionDataPayload {
  sessionId: string
  data: Uint8Array
}

export interface SessionClosedPayload {
  sessionId: string
  code?: number
  signal?: string
}

export interface HostKeyPayload {
  connectionId: string
  fingerprint: string
  isNew: boolean
}

export interface QuickCommand {
  id: string
  label: string
  command: string
}

export interface ZmodemEventPayload {
  sessionId: string
  transferId: string
  direction: 'send' | 'receive'
  type: 'start' | 'progress' | 'end' | 'error' | 'info'
  name?: string
  bytesSent?: number
  bytesTotal?: number
  message?: string
}

export type HighlightColor = 'red' | 'yellow' | 'green' | 'blue' | 'orange' | 'purple'

export interface HighlightRule {
  id: string
  /** 正则表达式（JS 语法） */
  pattern: string
  color: HighlightColor
  enabled: boolean
  /** 忽略大小写（默认 true，对英文关键词更贴合日志实践） */
  ignoreCase?: boolean
}

/** 终端配色主题（由 VSCode 主题 JSON 解析而来） */
export interface TerminalTheme {
  name: string
  background: string
  foreground: string
  cursor: string
  selectionBackground: string
  /** ANSI 16 基色：[黑 红 绿 黄 蓝 品红 青 白 | 亮黑 亮红 亮绿 亮黄 亮蓝 亮品红 亮青 亮白] */
  ansi: [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string
  ]
}

/** 内置默认主题（白天模式，VS Code Light+ 风格终端配色） */
export const DEFAULT_THEME: TerminalTheme = {
  name: 'BastionShell Light（默认）',
  background: '#ffffff',
  foreground: '#333333',
  cursor: '#007acc',
  selectionBackground: 'rgba(0, 122, 204, 0.25)',
  ansi: [
    '#000000',
    '#cd3131',
    '#107c10',
    '#949800',
    '#0451a5',
    '#bc05bc',
    '#0598bc',
    '#555555',
    '#666666',
    '#cd3131',
    '#14ce14',
    '#b5ba00',
    '#0451a5',
    '#bc05bc',
    '#0598bc',
    '#a5a5a5'
  ]
}

/** 内置暗色主题 */
export const DARK_THEME: TerminalTheme = {
  name: 'BastionShell Dark',
  background: '#12121a',
  foreground: '#e4e4ef',
  cursor: '#8ab4ff',
  selectionBackground: 'rgba(90, 120, 255, 0.35)',
  ansi: [
    '#000000',
    '#cd3131',
    '#0dbc79',
    '#e5e510',
    '#2472c8',
    '#bc3fbc',
    '#11a8cd',
    '#e5e5e5',
    '#666666',
    '#f14c4c',
    '#23d18b',
    '#f5f543',
    '#3b8eea',
    '#d670d6',
    '#29b8db',
    '#e5e5e5'
  ]
}

/** 部署任务（持久化到 localStorage，可反复一键执行）
 *  - profileId：堡垒机档案（连接入口，一次 MFA）
 *  - hosts：目标机器 host 列表（过堡垒机菜单批量连接）
 *  - uploads：要上传的本地文件路径列表（rz 上传到远程当前目录，靠前置命令 cd 过去）
 *  - preCommand：上传前执行的命令（如 sudo -i；最后一条命令 cd 到上传目录）
 *  - script：上传完成后执行的脚本
 */
export interface DeployTask {
  id: string
  name: string
  profileId: string
  hosts: string[]
  uploads: string[]
  preCommand: string
  script: string
  /** 堡垒机二级菜单选择用户序号（默认 1） */
  userChoice: string
}

/** 「AI 访问」页的数据（桌面版单令牌 + 与扩展共用的绑定文件） */
export interface AiBinding {
  alias: string
  sessionId: string
  name: string
}

export interface AiClient {
  clientId: string
  label: string
  scope: string
  scopeLabel: string
  plain: string
  can: string[] | null
  cannot: string[] | null
  isMain: boolean
  /** 扩展侧创建的客户端（桌面版只显示、权限在扩展侧管） */
  external: boolean
  bindings: AiBinding[]
}

export interface AiSessionOwner {
  clientId: string
  label: string
  alias: string
}

export interface AiSession {
  id: string
  name: string
  owners: AiSessionOwner[]
}

export interface AiAccess {
  endpoint: string
  tokenMasked: string
  token: string
  mainOnly: boolean
  clients: AiClient[]
  sessions: AiSession[]
  bindingsFile: string
  note: string
}
/** preload 暴露给渲染进程的 API 形状 */

/** 凭据弹窗的数据（Go: /api/credentials） */
export interface CredentialSlotView {
  has: boolean
  owners: string[]
  updatedAt: string
}

export interface CredentialRowView {
  name: string
  target: string
  authMethod: string
  password: CredentialSlotView
  passphrase: CredentialSlotView
}

export interface CredentialOrphanView {
  key: string
  owners: string[]
  kinds: string[]
  updatedAt: string
}

export interface CredentialsView {
  rows: CredentialRowView[]
  orphans: CredentialOrphanView[]
  indexFile: string
  note: string
}

// ────────────────────────────────────────────────────────────────
// 0.9.8：部署任务 / 部署报告（CLI `/api/deploy/*`，由 shim 暴露给桌面 UI）
// ────────────────────────────────────────────────────────────────

/** 任务列表里的阶段摘要（引用阶段带 fromTask） */
export interface DeployStageSummary {
  no: number
  name: string
  profileId: string
  fromTask?: string
  /** 该阶段的目标机列表（T3 提供；直连档案时可能是空数组，用任务级 targets 兜底） */
  hosts?: string[]
}

/** 运行中/已结束的统一进度信息（`/api/deploy/status` 的 running） */
export interface DeployRunningInfo {
  /** 本批运行的任务 id 列表（批量运行） */
  ids?: string[]
  /** 当前正在跑的任务 */
  taskId?: string
  taskName?: string
  stageNo?: number
  stageCount?: number
  stageName?: string
  currentHost?: string
  done?: number
  total?: number
  ok?: number
  failed?: number
  skipped?: number
  startedAt?: number | string
  /** 已收到停止请求（跑完当前这台后停） */
  stopping?: boolean
}

/** `finished`：最近一次运行结束后的汇总（`at` 可能是毫秒或 ISO 字符串，UI 兼容两种） */
export interface DeployFinishedInfo {
  at?: number | string
  ids?: string[]
  okCount?: number
  total?: number
  unit?: string
  taskName?: string
  stopped?: boolean
  error?: string
}

/** 共享任务列表项（`/api/deploy/tasks`） */
export interface DeployTaskSummary {
  id: string
  name: string
  path?: string
  /** 是否使用了 stages 多阶段写法 */
  staged?: boolean
  stages?: DeployStageSummary[]
  profileIds?: string[]
  /** 去重后的目标机列表（T3 实现）；旧约定是数量 number —— UI 两者都兼容 */
  targets?: string[] | number
  /** 目标机数量（T3 实现 `targetCount`；没有时按 targets 推导） */
  targetCount?: number
  errors?: string[]
  warnings?: string[]
  /** 运行中标记：boolean / running 对象 / null 均可能出现 */
  running?: boolean | DeployRunningInfo | null
}

export interface DeployLastReportSummary {
  name: string
  okCount: number
  total: number
  unit?: string
  at?: number | string
  mdPath?: string
}

export interface DeployTaskListResult {
  ok?: boolean
  error?: string
  tasks?: DeployTaskSummary[]
  running?: DeployRunningInfo | null
  lastReport?: DeployLastReportSummary | null
}

export interface DeployPlanStage {
  no?: number
  name?: string
  profileId?: string
  fromTask?: string
  hosts?: string[]
}

/** 任务展开后的计划（`/api/deploy/task` 的 plan） */
export interface DeployPlan {
  staged?: boolean
  stages?: DeployPlanStage[]
  errors?: string[]
  warnings?: string[]
  /** T3 实现为 `{id,name}[]`；兼容字符串数组 */
  referenced?: Array<{ id?: string; name?: string } | string>
}

export interface DeployTaskDetailResult {
  ok: boolean
  error?: string
  id?: string
  path?: string
  text?: string
  plan?: DeployPlan
  errors?: string[]
  warnings?: string[]
}

export interface DeploySaveResult {
  ok: boolean
  error?: string
  id?: string
  path?: string
  plan?: DeployPlan
  errors?: string[]
  warnings?: string[]
}

export interface DeployTemplateResult {
  ok: boolean
  error?: string
  text?: string
}

/** 高危命令命中（`needConfirm` 时返回，逐条展示阶段/命令/命中原因） */
export interface DeployDangerousHit {
  stage?: number | string
  stageName?: string
  /** 完整可读标签，如「阶段 1「名」· 前置命令」 */
  label?: string
  /** T3 实现为 `{id, why, matched}` 对象；兼容纯字符串 */
  hits?: Array<string | { id?: string; why?: string; matched?: string }>
  /** 已格式化的多行文本（可选） */
  detail?: string
}

export interface DeployRunResult {
  ok: boolean
  started?: boolean
  ids?: string[]
  needConfirm?: boolean
  dangerous?: DeployDangerousHit[]
  errors?: string[]
  error?: string
}

export interface DeployRerunResult extends DeployRunResult {}

export interface DeployStatusResult {
  ok?: boolean
  error?: string
  running?: DeployRunningInfo | null
  finished?: DeployFinishedInfo | null
}

export interface DeployReportResult {
  ok: boolean
  error?: string
  view?: {
    name?: string
    at?: number | string
    okCount?: number
    total?: number
    taskName?: string
    taskUri?: string
    hosts?: unknown[]
  }
  html?: string
  markdown?: string
  mdPath?: string
  jsonPath?: string
  name?: string
  okCount?: number
  total?: number
  unit?: string
  at?: number | string
  taskUri?: string
}

// ────────────────────────────────────────────────────────────────
// 0.9.8：ssh-config 导入 / 传输历史 / 性能监控（CLI `misc` 路由）
// ────────────────────────────────────────────────────────────────

/** `GET /api/ssh-config/candidates` 的候选（扁平对象；见 T2 约定） */
export interface SshConfigCandidate {
  name: string
  host: string
  port?: number
  username?: string
  authMethod?: 'password' | 'key' | string
  privateKeyPath?: string
  aliases?: string[]
  mode?: 'direct' | 'bastion' | string
  /** 与当前档案同名（忽略大小写）→ 默认不勾、标「已存在」 */
  existing?: boolean
  /** 预览说明（如「私钥 /…」「没写 IdentityFile，用默认密钥…」） */
  notes?: string[]
}

export interface SshConfigSkipped {
  name?: string
  alias?: string
  /** proxy / wildcard / duplicate */
  reason?: string
  /** 给人看的原因（含 ProxyJump/ProxyCommand 摘要） */
  detail?: string
}

export interface SshConfigCandidatesResult {
  ok: boolean
  error?: string
  path?: string
  candidates?: SshConfigCandidate[]
  skipped?: SshConfigSkipped[]
  existingNames?: string[]
  warnings?: string[]
  includedFiles?: string[]
}

/** 传输历史记录（沿用扩展 TransferRecord；CLI/桌面记录新增可选 `profile`） */
export interface TransferRecord {
  id?: string
  direction: 'send' | 'receive'
  name: string
  bytesSent?: number
  bytesTotal?: number
  localPath?: string
  remotePath?: string
  retryPaths?: string[]
  ok?: boolean | null
  error?: string
  startedAt?: number
  endedAt?: number
  speed?: number
  method?: 'sftp' | 'rz' | 'sz' | string
  note?: string
  /** 档案名（CLI/桌面记录带；扩展旧记录可能没有） */
  profile?: string
}

export interface TransferHistoryResult {
  ok: boolean
  error?: string
  records?: TransferRecord[]
}

/** `GET /api/monitor?profile=` 的采样（百分比 0–100，网络 bytes/s，内存 MB/字节） */
export interface MonitorSample {
  at?: number
  cpuPct?: number
  cpuCorePct?: number[]
  coreCount?: number
  memPct?: number
  memUsedMB?: number
  memTotalMB?: number
  memUsed?: number
  memTotal?: number
  swapPct?: number
  swapUsedMB?: number
  swapTotalMB?: number
  load?: number[]
  netRxBps?: number
  netTxBps?: number
  netIface?: string
  disk?: { mount?: string; usedPct?: number; usedMB?: number; totalMB?: number }
  uptimeSec?: number
}

export interface MonitorResult {
  ok?: boolean
  supported?: boolean
  profile?: string
  cached?: boolean
  sample?: MonitorSample
  error?: string
}

export interface BastionApi {
  connect(req: ConnectRequest): Promise<{ connectionId: string; ok?: boolean; message?: string }>
  answerAuth(nonce: string, value: string | null): Promise<boolean>
  closeConnection(connectionId: string): Promise<void>
  diagnose(connectionId: string): Promise<DiagnoseResult>
  openSession(opts: { connectionId: string; cols: number; rows: number }): Promise<SessionRef>
  writeSession(sessionId: string, data: string | Uint8Array): void
  resizeSession(sessionId: string, cols: number, rows: number): void
  closeSession(sessionId: string): void
  sendFiles(sessionId: string, paths: string[], overwrite?: 'skip' | 'overwrite' | 'rename'): Promise<void>
  /** 判断本地路径是否为目录（拖拽分流：文件夹→rsync 同步 / 文件→rz） */
  statPath(path: string): Promise<{ isDir: boolean; size: number }>
  /** 目录同步（rsync 传输桥：本地 ↔ 目标机，块级增量） */
  syncDirectory(req: {
    sessionId: string
    localPath: string
    remotePath: string
    direction: 'upload' | 'download'
  }): Promise<SyncResult>
  cancelTransfer(sessionId: string): void
  getPathForFile(file: File): string
  listQuickCommands(): Promise<QuickCommand[]>
  saveQuickCommand(cmd: QuickCommand): Promise<QuickCommand>
  deleteQuickCommand(id: string): Promise<void>
  sendCommand(sessionId: string, command: string): void
  listHighlightRules(): Promise<HighlightRule[]>
  saveHighlightRule(rule: HighlightRule): Promise<HighlightRule>
  deleteHighlightRule(id: string): Promise<void>
  /** 当前终端主题（默认主题则返回 DEFAULT_THEME） */
  getTheme(): Promise<TerminalTheme>
  /** 弹文件选择框导入 VSCode 主题 JSON；取消返回 null */
  importTheme(): Promise<TerminalTheme | null>
  /** 恢复默认主题（白天） */
  resetTheme(): Promise<TerminalTheme>
  /** 切换内置暗色主题 */
  builtinDarkTheme(): Promise<TerminalTheme>
  /** 打开外部链接（仅 http/https 白名单） */
  openExternal(url: string): Promise<boolean>
  /** 渲染层日志上报主进程（落盘诊断） */
  logToMain(level: 'info' | 'error', message: string): void
  /** 读取系统剪贴板文本 */
  readClipboard(): Promise<string>
  /** 写入系统剪贴板（供远端 vim OSC 52 复制桥接使用） */
  writeClipboard(text: string): void
  /** AI 访问页：令牌 / 权限 / 绑定 */
  /** 凭据弹窗：档案 × 凭据 × 孤儿（只含元数据，不含密码） */
  /** 查看/改凭据前的本人验证：系统认证优先；needPin=true 时带 pin 再调一次 */
  verifyUser(
    reason?: string,
    pin?: string,
    newPin?: string
  ): Promise<{ ok: boolean; kind?: string; reason?: string; needPin?: boolean; needSetup?: boolean }>
  getCredentials(): Promise<CredentialsView>
  /** 桌面 DPAPI 里的密码（查看/替换用；key = 档案名） */
  getPassword(key: string): Promise<string>
  setPassword(key: string, value: string): Promise<void>
  deletePassword(key: string): Promise<void>
  getAiAccess(): Promise<AiAccess>
  unbindAiBinding(payload: { clientId: string; alias?: string; sessionId?: string }): Promise<{ ok: boolean }>
  listProfiles(): Promise<ConnectionProfile[]>
  saveProfile(profile: ConnectionProfile): Promise<ConnectionProfile>
  deleteProfile(id: string): Promise<void>
  /** 弹文件选择框选私钥文件（OpenSSH PEM），取消返回 null */
  pickPrivateKey(): Promise<string | null>
  /** 端口转发：列出某档案的转发规则 */
  listForwardRules(profileId: string): Promise<PortForwardRule[]>
  /** 端口转发：保存（新增/更新）一条规则 */
  saveForwardRule(profileId: string, rule: PortForwardRule): Promise<PortForwardRule>
  /** 端口转发：删除一条规则 */
  deleteForwardRule(ruleId: string): Promise<void>
  /** 端口转发：在指定连接上启动一条规则 */
  startForward(connectionId: string, rule: PortForwardRule): Promise<{ ok: boolean; message: string }>
  /** 端口转发：停止一条规则 */
  stopForward(ruleId: string): Promise<void>
  /** 端口转发运行时状态订阅 */
  onForwardStatus(cb: (p: PortForwardStatusPayload) => void): () => void
  onAuthPrompt(cb: (p: AuthPromptPayload) => void): () => void
  onConnectionStatus(cb: (p: ConnectionStatusPayload) => void): () => void
  onRestored(cb: (p: RestoredPayload) => void): () => void
  onSessionData(cb: (p: SessionDataPayload) => void): () => void
  onSessionClosed(cb: (p: SessionClosedPayload) => void): () => void
  onHostKey(cb: (p: HostKeyPayload) => void): () => void
  onZmodemEvent(cb: (p: ZmodemEventPayload) => void): () => void
  /** 原生文件多选对话框，返回真实本地路径 */
  pickFiles(): Promise<string[]>
  /** API 基地址（`http://127.0.0.1:18090`，T4 导出；不要在前端硬编码端口） */
  getApiBase?(): string

  // ---- 部署任务与报告（0.9.8，CLI `/api/deploy/*`）----
  deployListTasks(): Promise<DeployTaskListResult>
  deployGetTask(id: string): Promise<DeployTaskDetailResult>
  /** `id` 传空串/undefined = 交给服务端按任务名自动生成 */
  deploySaveTask(id: string | undefined, text: string): Promise<DeploySaveResult>
  deployDeleteTask(id: string): Promise<{ ok: boolean; error?: string }>
  deployTemplate(profile: string): Promise<DeployTemplateResult>
  /** 高危命中且未带 confirm 时返回 `{ok:false, needConfirm:true, dangerous}` */
  deployRun(ids: string[], confirm?: boolean): Promise<DeployRunResult>
  deployStatus(): Promise<DeployStatusResult>
  deployStop(): Promise<{ ok: boolean; error?: string }>
  /** 无报告时返回 `{ok:false, error}`（404，不抛错） */
  deployLatestReport(): Promise<DeployReportResult>
  deployRerun(host: string, confirm?: boolean): Promise<DeployRerunResult>

  // ---- 杂项（0.9.8）----
  sshConfigCandidates(path?: string): Promise<SshConfigCandidatesResult>
  transferHistory(): Promise<TransferHistoryResult>
  clearTransferHistory(): Promise<{ ok: boolean; error?: string }>
  monitorSample(profile: string): Promise<MonitorResult>
}
