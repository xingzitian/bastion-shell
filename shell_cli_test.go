package main

// CLI 薄壳的最小测试：只测**纯函数**与路由契约（不 spawn 真 node，避免测试依赖网络/档案）。

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestExtractTermURL(t *testing.T) {
	cases := []struct {
		name string
		log  string
		want string
	}{
		{
			name: "真实日志行",
			log:  "[bastion] 主机指纹（sha256）：xxx\n[bastion] MCP 已启动：http://127.0.0.1:55994/mcp\n[bastion] 浏览器打开：http://127.0.0.1:55995/term?token=abc123\n",
			want: "http://127.0.0.1:55995/term?token=abc123",
		},
		{
			name: "输出被切成两块（跨 chunk 拼接）",
			log:  "[bastion] 浏览器打开：http://127.0.0.1:520",
			want: "", // 单独一块不完整 → 不该误判
		},
		{
			name: "没有地址",
			log:  "[bastion] 连接失败",
			want: "",
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := extractTermURL(c.log); got != c.want {
				t.Fatalf("extractTermURL() = %q, want %q", got, c.want)
			}
		})
	}
}

func TestExtractTermURLAcrossChunks(t *testing.T) {
	// 分块到达：拼起来之后要能取到
	acc := "[bastion] 浏览器打开：http://127.0.0.1:52"
	acc += "999/term?token=deadbeef\n"
	if got := extractTermURL(acc); got != "http://127.0.0.1:52999/term?token=deadbeef" {
		t.Fatalf("跨块拼接失败：%q", got)
	}
}

func TestCliShellRouteRequiresProfile(t *testing.T) {
	mux := http.NewServeMux()
	registerCliShellRoutes(mux)
	req := httptest.NewRequest(http.MethodGet, "/api/shell/cli", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("缺 profile 应该 400，实际 %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "profile") {
		t.Fatalf("错误信息应说明要 profile：%s", rec.Body.String())
	}
}

func TestCliShellStopRejectsGet(t *testing.T) {
	mux := http.NewServeMux()
	registerCliShellRoutes(mux)
	req := httptest.NewRequest(http.MethodGet, "/api/shell/cli/stop", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("stop 只接受 POST，实际 %d", rec.Code)
	}
}

func TestCliShellReportsMissingCliPath(t *testing.T) {
	t.Setenv("BASTIONSHELL_CLI_JS", "")
	// 清掉可能存在的兜底路径：直接断言错误信息里给了"怎么设"
	if _, err := cliScriptPath(); err == nil {
		t.Skip("本机 exe 同目录恰好有 bastion-cli/main.js，跳过")
	} else if !strings.Contains(err.Error(), "BASTIONSHELL_CLI_JS") {
		t.Fatalf("错误信息应给出设置方法：%v", err)
	}
}

func TestExtractEndpoint(t *testing.T) {
	line := "[bastion] 端点：{\"url\":\"http://127.0.0.1:39391/mcp\"," +
		"\"token\":\"tok123\",\"termUrl\":\"http://127.0.0.1:59520/term?token=tok123\"," +
		"\"port\":39391,\"actualPort\":39391,\"legacy\":true}\n"
	ep := extractEndpoint(line)
	if ep == nil {
		t.Fatal("没解析出来")
	}
	if ep.URL != "http://127.0.0.1:39391/mcp" || ep.Token != "tok123" {
		t.Fatalf("字段不对：%+v", ep)
	}
	if ep.TermURL == "" || ep.ActualPort != 39391 {
		t.Fatalf("termUrl/actualPort 不对：%+v", ep)
	}
	if extractEndpoint("没有端点行") != nil {
		t.Fatal("不该解析出东西")
	}
}
func TestEndpointRouteBeforeStart(t *testing.T) {
	mux := http.NewServeMux()
	registerCliShellRoutes(mux)
	req := httptest.NewRequest(http.MethodGet, "/api/shell/endpoint", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("endpoint 应 200，实际 %d", rec.Code)
	}
	body := rec.Body.String()
	if !strings.Contains(body, `"running":false`) {
		t.Fatalf("启动前应报 running:false，实际：%s", body)
	}
}

func TestFsProbeRoute(t *testing.T) {
	mux := http.NewServeMux()
	registerFsProbeRoute(mux)
	req := httptest.NewRequest(http.MethodGet, "/api/shell/fs-probe", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("fs-probe 应 200，实际 %d", rec.Code)
	}
	var rows []struct {
		Dir   string `json:"dir"`
		OK    bool   `json:"ok"`
		Error string `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &rows); err != nil {
		t.Fatalf("返回不是 JSON：%v（%s）", err, rec.Body.String())
	}
	if len(rows) == 0 {
		t.Fatal("应该至少探测一个目录")
	}
	// 至少有一行同时带 dir
	if rows[0].Dir == "" {
		t.Fatalf("探测结果缺 dir：%+v", rows[0])
	}
}

// ───────────────────────── 全局代理 / 调试环境变量（0.4.23）─────────────────────────
//
// 桌面启动 core（`ui`）与 ⚡（`serve`）时：
//   - BASTIONSHELL_PROXY 非空 → 追加 `--proxy <value>`（本地 SSH 代理，CLI 侧优先于档案/全局）；
//   - BASTIONSHELL_DEBUG → 显式映射成 `-v/-vv/-vvv`（与 core 的 parseDebugLevel 同规则）。
// 这里只测纯函数/环境变量→参数映射（不 spawn 真 node、不连真机）。

func TestCliProxyArgsFromEnv(t *testing.T) {
	cases := []struct {
		name string
		env  string
		want []string
	}{
		{"未设", "", nil},
		{"纯空白", "   ", nil},
		{"socks5", "socks5://127.0.0.1:7890", []string{"--proxy", "socks5://127.0.0.1:7890"}},
		{"http 带空白", "  http://127.0.0.1:7891  ", []string{"--proxy", "http://127.0.0.1:7891"}},
		{"direct", "direct", []string{"--proxy", "direct"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Setenv("BASTIONSHELL_PROXY", c.env)
			got := cliProxyArgs()
			if strings.Join(got, "\x00") != strings.Join(c.want, "\x00") {
				t.Fatalf("cliProxyArgs() = %#v, want %#v", got, c.want)
			}
		})
	}
}

func TestCliDebugArgsFor(t *testing.T) {
	cases := []struct {
		raw  string
		want []string
	}{
		{"", nil},
		{"   ", nil},
		{"0", nil},
		{"off", nil},
		{"OFF", nil},
		{"false", nil},
		{"none", nil},
		{"1", []string{"-v"}},
		{"v", []string{"-v"}},
		{"V", []string{"-v"}},
		{"true", []string{"-v"}},
		{"verbose", []string{"-v"}},
		{"info", []string{"-v"}},
		{"-v", []string{"-v"}},
		{"--verbose", []string{"-v"}},
		{"2", []string{"-vv"}},
		{"vv", []string{"-vv"}},
		{"-vv", []string{"-vv"}},
		{"3", []string{"-vvv"}},
		{"vvv", []string{"-vvv"}},
		{"debug", []string{"-vvv"}},
		{"trace", []string{"-vvv"}},
		{"all", []string{"-vvv"}},
		{"-vvv", []string{"-vvv"}},
		{"--debug", []string{"-vvv"}}, // 与 core 的 parseDebugLevel 一致：--debug = 3 级
		{"-vvvv", []string{"-vvv"}},   // 夹到 3 级
		{"不知道", nil},
	}
	for _, c := range cases {
		got := cliDebugArgsFor(c.raw)
		if strings.Join(got, " ") != strings.Join(c.want, " ") {
			t.Errorf("cliDebugArgsFor(%q) = %#v, want %#v", c.raw, got, c.want)
		}
	}
}

func TestCliDebugArgsFromEnv(t *testing.T) {
	t.Setenv("BASTIONSHELL_DEBUG", "vv")
	if got := cliDebugArgs(); len(got) != 1 || got[0] != "-vv" {
		t.Fatalf("BASTIONSHELL_DEBUG=vv 应该映射成 -vv，得到 %#v", got)
	}
	t.Setenv("BASTIONSHELL_DEBUG", "")
	if got := cliDebugArgs(); got != nil {
		t.Fatalf("没设 BASTIONSHELL_DEBUG 不该追加参数，得到 %#v", got)
	}
}

// TestCliProxyArgDoesNotCollideWithShellBase 守住 0.4.23 的改名：
// `--proxy` 是本地 SSH 代理（BASTIONSHELL_PROXY），Go 壳反向代理地址必须叫 `--shell-base`，
// 两者不能互相覆盖（0.4.13 撞名导致界面会话全连不上）。
func TestCliProxyArgDoesNotCollideWithShellBase(t *testing.T) {
	t.Setenv("BASTIONSHELL_PROXY", "socks5://127.0.0.1:7890")
	proxyArgs := cliProxyArgs()
	if len(proxyArgs) != 2 || proxyArgs[0] != "--proxy" || proxyArgs[1] != "socks5://127.0.0.1:7890" {
		t.Fatalf("代理参数不对：%#v", proxyArgs)
	}
	for _, a := range proxyArgs {
		if strings.Contains(a, "--shell-base") {
			t.Fatalf("代理参数里混进了 --shell-base：%#v", proxyArgs)
		}
	}
}

// 索引辅助：在 argv 里找 `--flag value` 的值（找不到返回 ""）
func argValue(args []string, flag string) string {
	for i := 0; i+1 < len(args); i++ {
		if args[i] == flag {
			return args[i+1]
		}
	}
	return ""
}

func hasArg(args []string, want string) bool {
	for _, a := range args {
		if a == want {
			return true
		}
	}
	return false
}

func TestBuildServeArgsWithProxyAndDebug(t *testing.T) {
	t.Setenv("BASTIONSHELL_PROXY", "socks5://127.0.0.1:7890")
	t.Setenv("BASTIONSHELL_DEBUG", "vv")
	args := buildServeArgs("/repo/out/cli/main.js", []string{"a", "b"}, "/tmp/mcp.json", "39311", 4242)
	if args[0] != "/repo/out/cli/main.js" || args[1] != "serve" || args[2] != "a" || args[3] != "b" {
		t.Fatalf("开头不对：%#v", args)
	}
	if got := argValue(args, "--proxy"); got != "socks5://127.0.0.1:7890" {
		t.Fatalf("serve 参数里应该有 --proxy <value>，得到 %#v", args)
	}
	if !hasArg(args, "-vv") {
		t.Fatalf("serve 参数里应该有 -vv（BASTIONSHELL_DEBUG=vv），得到 %#v", args)
	}
	if hasArg(args, "--shell-base") {
		t.Fatalf("serve 不该带 --shell-base：%#v", args)
	}
	if got := argValue(args, "--parent-pid"); got != "4242" {
		t.Fatalf("--parent-pid 不对：%#v", args)
	}
	if got := argValue(args, "--mcp-file"); got != "/tmp/mcp.json" {
		t.Fatalf("--mcp-file 不对：%#v", args)
	}
	if got := argValue(args, "--port"); got != "39311" {
		t.Fatalf("--port 不对：%#v", args)
	}
	if !hasArg(args, "--passwords-stdin") || !hasArg(args, "--print-endpoint") {
		t.Fatalf("缺 --passwords-stdin/--print-endpoint：%#v", args)
	}
}

func TestBuildServeArgsWithoutEnvKeepsOldShape(t *testing.T) {
	t.Setenv("BASTIONSHELL_PROXY", "")
	t.Setenv("BASTIONSHELL_DEBUG", "")
	args := buildServeArgs("/repo/out/cli/main.js", []string{"a"}, "", "", 7)
	// 没设环境变量：不追加 --proxy / -v*，也不该有 --mcp-file
	if hasArg(args, "--proxy") || hasArg(args, "-v") || hasArg(args, "-vv") || hasArg(args, "-vvv") {
		t.Fatalf("没设 env 不该追加代理/调试参数：%#v", args)
	}
	if hasArg(args, "--mcp-file") {
		t.Fatalf("mcpFile 为空不该带 --mcp-file：%#v", args)
	}
}

func TestBuildUiArgsWithProxyAndDebug(t *testing.T) {
	t.Setenv("BASTIONSHELL_PROXY", "http://127.0.0.1:7891")
	t.Setenv("BASTIONSHELL_DEBUG", "3")
	args := buildUiArgs("/repo/out/cli/main.js", 18090, 18091, 39311, "/tmp/mcp.json", 4242, true)
	if args[0] != "/repo/out/cli/main.js" || args[1] != "ui" {
		t.Fatalf("开头不对：%#v", args)
	}
	// ⚠️ 0.4.23：Go 壳地址仍是 --shell-base，本地代理是 --proxy（分开两个）
	if got := argValue(args, "--shell-base"); got != "http://127.0.0.1:18091" {
		t.Fatalf("--shell-base 不对（不能被 --proxy 顶掉）：%#v", args)
	}
	if got := argValue(args, "--proxy"); got != "http://127.0.0.1:7891" {
		t.Fatalf("ui 参数里应该有 --proxy <value>：%#v", args)
	}
	if !hasArg(args, "-vvv") {
		t.Fatalf("BASTIONSHELL_DEBUG=3 应该映射成 -vvv：%#v", args)
	}
	if got := argValue(args, "--port"); got != "18090" {
		t.Fatalf("--port 不对：%#v", args)
	}
	if got := argValue(args, "--mcp-port"); got != "39311" {
		t.Fatalf("--mcp-port 不对：%#v", args)
	}
	if !hasArg(args, "--print-endpoint") || !hasArg(args, "--passwords-stdin") {
		t.Fatalf("缺 --print-endpoint/--passwords-stdin：%#v", args)
	}
}

func TestBuildUiArgsWithoutEnvKeepsOldShape(t *testing.T) {
	t.Setenv("BASTIONSHELL_PROXY", "")
	t.Setenv("BASTIONSHELL_DEBUG", "")
	args := buildUiArgs("/repo/out/cli/main.js", 18090, 18091, 0, "", 7, false)
	if hasArg(args, "--proxy") || hasArg(args, "-v") || hasArg(args, "-vv") || hasArg(args, "-vvv") {
		t.Fatalf("没设 env 不该追加代理/调试参数：%#v", args)
	}
	if hasArg(args, "--mcp-port") || hasArg(args, "--print-endpoint") || hasArg(args, "--passwords-stdin") {
		t.Fatalf("没传 mcp/密码时不该带这些参数：%#v", args)
	}
	if got := argValue(args, "--shell-base"); got != "http://127.0.0.1:18091" {
		t.Fatalf("--shell-base 必须一直在：%#v", args)
	}
}
