package main

// 本地 PIN 锁（与扩展侧 `src/core/vaultLock.ts` 同一份文件、同一套规则）。
//
// 存什么：只存 scrypt 哈希 + 盐（`<共享目录>/vault-lock.json`），不存 PIN 本身。
// 用途：系统认证（Windows Hello）不可用时的兜底 —— 服务器上常见"没配 Hello"。
// 防爆破：失败次数/冷却写进文件，重启也算数。
//
// 注意：这是**门禁**不是加密层：密码仍在 DPAPI 里，只是"查看/修改"前要先验本人。

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/scrypt"
)

const vaultLockFile = "vault-lock.json"

const (
	vaultUnlockTTLMs = 5 * 60_000
	vaultMaxFails    = 5
	vaultCooldownMs  = 30_000
)

type vaultLockData struct {
	Version     int    `json:"version"`
	Algo        string `json:"algo"`
	Salt        string `json:"salt"`
	Hash        string `json:"hash"`
	N           int    `json:"n"`
	R           int    `json:"r"`
	P           int    `json:"p"`
	Fails       int    `json:"fails"`
	LockedUntil int64  `json:"lockedUntil"`
	UpdatedAt   string `json:"updatedAt"`
}

var (
	vaultMu          sync.Mutex
	vaultUnlockedAt  int64
	vaultUnlockUntil int64
)

func vaultLockPath() string {
	return sharedFilePath(vaultLockFile)
}

func readVaultLock() (vaultLockData, bool) {
	var d vaultLockData
	raw, err := os.ReadFile(vaultLockPath())
	if err != nil {
		return d, false
	}
	if err := json.Unmarshal(raw, &d); err != nil || strings.TrimSpace(d.Hash) == "" || strings.TrimSpace(d.Salt) == "" {
		return vaultLockData{}, false
	}
	if d.N <= 0 {
		d.N = 8192
	}
	if d.R <= 0 {
		d.R = 8
	}
	if d.P <= 0 {
		d.P = 1
	}
	return d, true
}

func writeVaultLock(d vaultLockData) error {
	path := vaultLockPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(d, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, append(raw, '\n'), 0o600)
}

func vaultScrypt(pin, salt string, n, r, p int) ([]byte, error) {
	saltRaw, err := base64.StdEncoding.DecodeString(salt)
	if err != nil {
		return nil, err
	}
	return scrypt.Key([]byte(strings.TrimSpace(pin)), saltRaw, 32, n, r, p)
}

// vaultHasPin 设过 PIN 没有
func vaultHasPin() bool {
	_, ok := readVaultLock()
	return ok
}

// vaultSetPin 设置/重设 PIN（与扩展侧规则一致：4–64 位，scrypt 参数相同）
func vaultSetPin(pin string) error {
	v := strings.TrimSpace(pin)
	if len([]rune(v)) < 4 {
		return errors.New("PIN 至少 4 位")
	}
	if len([]rune(v)) > 64 {
		return errors.New("PIN 太长了（最多 64 位）")
	}
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return err
	}
	saltB64 := base64.StdEncoding.EncodeToString(salt)
	hash, err := vaultScrypt(v, saltB64, 8192, 8, 1)
	if err != nil {
		return err
	}
	vaultMu.Lock()
	defer vaultMu.Unlock()
	now := time.Now().UnixMilli()
	err = writeVaultLock(vaultLockData{
		Version: 1, Algo: "scrypt", Salt: saltB64, Hash: base64.StdEncoding.EncodeToString(hash),
		N: 8192, R: 8, P: 1, Fails: 0, LockedUntil: 0, UpdatedAt: time.Now().UTC().Format(time.RFC3339),
	})
	if err == nil {
		vaultUnlockUntil = now + vaultUnlockTTLMs
	}
	return err
}

// vaultVerifyPin 验 PIN（带冷却）。返回 (ok, 给用户看的原因)。
func vaultVerifyPin(pin string) (bool, string) {
	vaultMu.Lock()
	defer vaultMu.Unlock()
	d, ok := readVaultLock()
	if !ok {
		return false, "本机还没设置 PIN"
	}
	now := time.Now().UnixMilli()
	if d.LockedUntil > now {
		return false, "失败次数太多，请等 " + strconv.FormatInt((d.LockedUntil-now)/1000+1, 10) + " 秒"
	}
	got, err := vaultScrypt(pin, d.Salt, d.N, d.R, d.P)
	want, derr := base64.StdEncoding.DecodeString(d.Hash)
	if err != nil || derr != nil || len(got) != len(want) {
		return false, "PIN 校验失败"
	}
	if subtle.ConstantTimeCompare(got, want) == 1 {
		if d.Fails != 0 || d.LockedUntil != 0 {
			d.Fails = 0
			d.LockedUntil = 0
			d.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
			_ = writeVaultLock(d)
		}
		vaultUnlockUntil = now + vaultUnlockTTLMs
		return true, ""
	}
	d.Fails++
	d.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	if d.Fails >= vaultMaxFails {
		d.Fails = 0
		d.LockedUntil = now + vaultCooldownMs
		_ = writeVaultLock(d)
		return false, "PIN 错太多次，先等 " + strconv.FormatInt(vaultCooldownMs/1000, 10) + " 秒"
	}
	_ = writeVaultLock(d)
	left := vaultMaxFails - d.Fails
	return false, "PIN 不对（还能试 " + strconv.FormatInt(int64(left), 10) + " 次）"
}

// vaultIsUnlocked 最近一次验证是否还有效（5 分钟）
func vaultIsUnlocked() bool {
	vaultMu.Lock()
	defer vaultMu.Unlock()
	return vaultUnlockUntil > time.Now().UnixMilli()
}
