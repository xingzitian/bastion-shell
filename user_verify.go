package main

// 「显示密码前先验本人」：Windows Hello（WinRT UserConsentVerifier），不可用时回落本地 PIN。
//
// 与扩展侧 `src/core/systemAuth.ts` 是同一份契约（脚本、环境变量、输出格式都一样）：
//   - 原因走环境变量 BASTION_AUTH_REASON，绝不拼进脚本（避免引号/注入）；
//   - 脚本用 `-EncodedCommand`（base64 UTF-16LE）传，换行/中文都不怕；
//   - 结果从 `BASTION_RESULT=<枚举名>` 里取。
//
// 真机事实（2026-12-02）：这台服务器 `CheckAvailabilityAsync` 返回 DeviceNotPresent，
// 所以「Hello 不可用 → 用 PIN」是常态路径，不是边角。

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"time"
	"unicode/utf16"
)

var windowsPlatform = runtime.GOOS == "windows"

// 与 TS 版一致的 WinRT 枚举 → 人话
var helloAvailabilityReason = map[string]string{
	"Available":           "",
	"DeviceNotPresent":    "这台机器没有可用的 Windows Hello 设备（PIN/指纹/人脸都没配）",
	"NotConfiguredForUser": "当前 Windows 用户没有配置 Windows Hello（设置 → 账户 → 登录选项）",
	"DisabledByPolicy":    "Windows Hello 被组策略禁用",
	"DeviceBusy":          "Windows Hello 正忙，稍后再试",
}

var helloResultReason = map[string]string{
	"Verified":            "",
	"DeviceNotPresent":    "这台机器没有可用的 Windows Hello 设备",
	"NotConfiguredForUser": "当前用户没有配置 Windows Hello",
	"DisabledByPolicy":    "Windows Hello 被组策略禁用",
	"DeviceBusy":          "Windows Hello 正忙",
	"RetriesExhausted":    "验证失败次数太多，稍后再试",
	"Canceled":            "你取消了验证",
}

// windowsAuthScript 与 src/core/systemAuth.ts 的 buildWindowsAuthScript 逐字对应
func windowsAuthScript(mode string) string {
	call := "$op = $t::CheckAvailabilityAsync(); $enumType = [Windows.Security.Credentials.UI.UserConsentVerifierAvailability]"
	if mode == "verify" {
		call = "$op = $t::RequestVerificationAsync($env:BASTION_AUTH_REASON); $enumType = [Windows.Security.Credentials.UI.UserConsentVerificationResult]"
	}
	return strings.Join([]string{
		`$ErrorActionPreference = "Stop"`,
		`Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null`,
		`$t = [Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]`,
		call,
		`$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {`,
		`  $_.Name -eq "AsTask" -and $_.GetParameters().Count -eq 1 -and`,
		`  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + "`1" + `'`,
		`})[0]`,
		`$task = $asTask.MakeGenericMethod($enumType).Invoke($null, @($op))`,
		`$task.Wait(120000) | Out-Null`,
		`Write-Output ("BASTION_RESULT=" + $task.Result)`,
	}, "\r\n")
}

// encodePowerShell 把脚本编成 base64(UTF-16LE)（-EncodedCommand 要的格式）
func encodePowerShell(script string) string {
	u := utf16.Encode([]rune(script))
	buf := make([]byte, 0, len(u)*2)
	for _, v := range u {
		buf = append(buf, byte(v), byte(v>>8))
	}
	return base64.StdEncoding.EncodeToString(buf)
}

// parseAuthOutput 从 PowerShell 输出取枚举名（纯函数）
func parseAuthOutput(out string) string {
	const marker = "BASTION_RESULT="
	i := strings.Index(out, marker)
	if i < 0 {
		return ""
	}
	rest := out[i+len(marker):]
	end := 0
	for end < len(rest) {
		c := rest[end]
		if (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') {
			end++
			continue
		}
		break
	}
	return rest[:end]
}

func runWindowsAuth(mode, reason string, timeoutSec int) string {
	if !windowsPlatform {
		return ""
	}
	cmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encodePowerShell(windowsAuthScript(mode)))
	hideWindow(cmd)
	cmd.Env = append(os.Environ(), "BASTION_AUTH_REASON="+reason)
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &out
	if err := cmd.Start(); err != nil {
		return ""
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	select {
	case <-done:
	case <-time.After(time.Duration(timeoutSec) * time.Second):
		_ = cmd.Process.Kill()
	}
	return out.String()
}

// checkUserVerification 这台机器能用什么方式验本人
type userVerifyCheck struct {
	Available bool   `json:"available"`
	Kind      string `json:"kind"` // windows-hello | pin | none
	Reason    string `json:"reason"`
	HasPin    bool   `json:"hasPin"`
}

func checkUserVerification() userVerifyCheck {
	hasPin := vaultHasPin()
	if windowsPlatform {
		value := parseAuthOutput(runWindowsAuth("check", "", 15))
		if value == "Available" {
			return userVerifyCheck{Available: true, Kind: "windows-hello", HasPin: hasPin}
		}
		reason := helloAvailabilityReason[value]
		if reason == "" {
			reason = "调用 Windows Hello 失败（PowerShell/WinRT 不可用）"
		}
		if hasPin {
			return userVerifyCheck{Available: true, Kind: "pin", Reason: reason + "；改用本地 PIN", HasPin: true}
		}
		return userVerifyCheck{Available: false, Kind: "none", Reason: reason + "；也还没设本地 PIN", HasPin: false}
	}
	if hasPin {
		return userVerifyCheck{Available: true, Kind: "pin", HasPin: true}
	}
	return userVerifyCheck{Available: false, Kind: "none", Reason: "这个平台没有系统认证，也还没设本地 PIN", HasPin: false}
}

// requestUserVerification 要一次验证。返回 (ok, kind, 原因, 是否还需要 PIN)。
func requestUserVerification(reason string) (bool, string, string, bool) {
	if windowsPlatform {
		value := parseAuthOutput(runWindowsAuth("verify", reason, 180))
		switch value {
		case "Verified":
			return true, "windows-hello", "", false
		case "Canceled":
			// 用户主动取消：**不要**偷偷降级成 PIN（否则像是绕过了系统认证）
			return false, "windows-hello", helloResultReason["Canceled"], false
		case "", "DeviceNotPresent", "NotConfiguredForUser", "DisabledByPolicy":
			// 这台机器根本用不了 Hello：有 PIN 就让输 PIN，没 PIN 就引导设一个。
			// （"调用失败"也走这条：否则用户会被卡在"为什么不让我用 PIN"）
			if vaultHasPin() {
				return false, "windows-hello", "", true
			}
			return false, "none", helloAvailabilityReason[value] + "；也还没设本地 PIN", false
		default:
			// DeviceBusy / RetriesExhausted 这类：这次不行，但有 PIN 的话可以用 PIN
			if vaultHasPin() {
				return false, "windows-hello", helloResultReason[value], true
			}
			return false, "windows-hello", helloResultReason[value], false
		}
	}
	if vaultHasPin() {
		return false, "pin", "", true
	}
	return false, "none", "这台机器没有系统认证，也还没设本地 PIN（先在 VS Code 扩展的凭据面板里设一个）", false
}

// registerVerifyRoutes 挂 /api/verify-user
func registerVerifyRoutes(mux *http.ServeMux) {
	writeJSON := func(w http.ResponseWriter, code int, v interface{}) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(code)
		_ = json.NewEncoder(w).Encode(v)
	}
	mux.HandleFunc("/api/verify-user", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			writeJSON(w, http.StatusOK, checkUserVerification())
			return
		}
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		var body struct {
			Reason string `json:"reason"`
			Pin    string `json:"pin"`
			NewPin string `json:"newPin"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		if vaultIsUnlocked() {
			writeJSON(w, http.StatusOK, map[string]interface{}{"ok": true, "kind": "cached"})
			return
		}
		if strings.TrimSpace(body.NewPin) != "" {
			if err := vaultSetPin(body.NewPin); err != nil {
				writeJSON(w, http.StatusOK, map[string]interface{}{"ok": false, "kind": "pin", "reason": err.Error()})
				return
			}
			writeJSON(w, http.StatusOK, map[string]interface{}{"ok": true, "kind": "pin"})
			return
		}
		if strings.TrimSpace(body.Pin) != "" {
			ok, why := vaultVerifyPin(body.Pin)
			if !ok {
				writeJSON(w, http.StatusOK, map[string]interface{}{"ok": false, "kind": "pin", "reason": why})
				return
			}
			writeJSON(w, http.StatusOK, map[string]interface{}{"ok": true, "kind": "pin"})
			return
		}
		ok, kind, why, needPin := requestUserVerification(body.Reason)
		// 没有系统认证、也还没设 PIN：让界面直接引导"设一个"
		needSetup := !ok && !needPin && !vaultHasPin()
		writeJSON(w, http.StatusOK, map[string]interface{}{"ok": ok, "kind": kind, "reason": why, "needPin": needPin, "needSetup": needSetup})
	})
}
