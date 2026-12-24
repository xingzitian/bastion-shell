package main

// 「显示密码前先验本人」的桌面侧：Windows Hello 的调用参数 + 本地 PIN 兜底。
//
// 与扩展侧 src/test/systemAuth.test.ts 是同一组约束：脚本是常量、原因走环境变量、
// 非 Windows 平台必须"明确不可用"而不是假装成功。

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf16"
)

func TestWindowsAuthScriptShape(t *testing.T) {
	verify := windowsAuthScript("verify")
	for _, want := range []string{"RequestVerificationAsync", "$env:BASTION_AUTH_REASON", "BASTION_RESULT="} {
		if !strings.Contains(verify, want) {
			t.Fatalf("verify 脚本缺少 %q：%s", want, verify)
		}
	}
	check := windowsAuthScript("check")
	if !strings.Contains(check, "CheckAvailabilityAsync") || strings.Contains(check, "RequestVerificationAsync") {
		t.Fatalf("check 脚本不该要验证：%s", check)
	}
}

func TestEncodePowerShellRoundTrip(t *testing.T) {
	script := windowsAuthScript("check")
	enc := encodePowerShell(script)
	raw, err := base64.StdEncoding.DecodeString(enc)
	if err != nil {
		t.Fatalf("不是合法 base64：%v", err)
	}
	if len(raw)%2 != 0 {
		t.Fatalf("UTF-16LE 字节数应为偶数，实际 %d", len(raw))
	}
	u := make([]uint16, 0, len(raw)/2)
	for i := 0; i+1 < len(raw); i += 2 {
		u = append(u, uint16(raw[i])|uint16(raw[i+1])<<8)
	}
	if got := string(utf16.Decode(u)); got != script {
		t.Fatalf("编解码不一致：\n got=%q\nwant=%q", got, script)
	}
}

func TestParseAuthOutput(t *testing.T) {
	cases := map[string]string{
		"乱七八糟\r\nBASTION_RESULT=Available\r\n": "Available",
		"BASTION_RESULT=Verified":                "Verified",
		"没有这一行":                              "",
		"BASTION_RESULT=":                        "",
	}
	for in, want := range cases {
		if got := parseAuthOutput(in); got != want {
			t.Fatalf("parse(%q) = %q，期望 %q", in, got, want)
		}
	}
}

// forceNonWindows：这两个用例验证的是「没有系统认证时走本地 PIN / 明确拒绝」的分支。
// CI 在 windows-latest 上跑：不强制关掉 windowsPlatform 的话，它们会真的去调 WinRT
// （runner 上可能报不同 Availability / 走 windows-hello 分支），断言就不成立了。
func forceNonWindows(t *testing.T) {
	t.Helper()
	old := windowsPlatform
	windowsPlatform = false
	t.Cleanup(func() { windowsPlatform = old })
}

// 非 Windows：必须明确说不可用，不能假装成功（把平台强制成非 Windows 来测这条分支）
func TestCheckUserVerificationNonWindows(t *testing.T) {
	isolate(t)
	forceNonWindows(t)
	c := checkUserVerification()
	if c.Available {
		t.Fatalf("没 PIN 又非 Windows，不该可用：%+v", c)
	}
	if c.Kind != "none" {
		t.Fatalf("kind 应为 none：%+v", c)
	}
	ok, _, reason, needPin := requestUserVerification("查看密码")
	if ok || needPin {
		t.Fatalf("非 Windows 且没 PIN：应直接拒绝，实际 ok=%v needPin=%v", ok, needPin)
	}
	if reason == "" {
		t.Fatal("拒绝时必须给原因")
	}
}

func TestVaultPinSetAndVerify(t *testing.T) {
	isolate(t)
	if vaultHasPin() {
		t.Fatal("干净目录不该有 PIN")
	}
	if err := vaultSetPin("1234"); err != nil {
		t.Fatalf("设 PIN 失败：%v", err)
	}
	if !vaultHasPin() {
		t.Fatal("设完应能读到")
	}
	if ok, why := vaultVerifyPin("1234"); !ok {
		t.Fatalf("正确 PIN 应通过：%s", why)
	}
	if ok, _ := vaultVerifyPin("0000"); ok {
		t.Fatal("错误 PIN 不能通过")
	}
}

func TestVaultPinFileHasNoPlaintext(t *testing.T) {
	isolate(t)
	if err := vaultSetPin("my-secret-pin"); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(vaultLockPath())
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "my-secret-pin") {
		t.Fatalf("PIN 明文落盘了：%s", string(raw))
	}
	if !strings.Contains(string(raw), `"scrypt"`) {
		t.Fatalf("应写 scrypt 参数：%s", string(raw))
	}
}

func TestVaultPinCooldown(t *testing.T) {
	isolate(t)
	if err := vaultSetPin("abcd"); err != nil {
		t.Fatal(err)
	}
	var last string
	for i := 0; i < vaultMaxFails; i++ {
		_, last = vaultVerifyPin("0000")
	}
	if !strings.Contains(last, "先等") {
		t.Fatalf("错到上限应进入冷却，实际：%q", last)
	}
	if ok, _ := vaultVerifyPin("abcd"); ok {
		t.Fatal("冷却期内即使 PIN 正确也不能放行")
	}
}

func TestVaultPinTooShort(t *testing.T) {
	isolate(t)
	if err := vaultSetPin("12"); err == nil {
		t.Fatal("少于 4 位应拒绝")
	}
}

func TestCheckWithPinFallsBackToPin(t *testing.T) {
	isolate(t)
	forceNonWindows(t)
	if err := vaultSetPin("1234"); err != nil {
		t.Fatal(err)
	}
	c := checkUserVerification()
	if !c.Available || c.Kind != "pin" {
		t.Fatalf("有 PIN 时应可用且 kind=pin：%+v", c)
	}
	ok, kind, _, needPin := requestUserVerification("查看密码")
	if ok || !needPin || kind != "pin" {
		t.Fatalf("应要求输 PIN：ok=%v kind=%s needPin=%v", ok, kind, needPin)
	}
}

func TestVaultLockPathInSharedDir(t *testing.T) {
	dir := isolate(t)
	if got, want := vaultLockPath(), filepath.Join(dir, "vault-lock.json"); got != want {
		t.Fatalf("锁文件应在共享目录：got=%s want=%s", got, want)
	}
}
