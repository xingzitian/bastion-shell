package main

// version_test.go —— 盯着版本号三处一致（version.go / wails.json / frontend/package.json）。
//
// 背景：version 会写进 MCP 的 serverInfo 给 AI 看，也会显示在界面/关于里；
// 三处对不上就会让「你用的是哪个版本」变成猜谜。改版本号时记得一起改：
//   - version.go（const version）
//   - wails.json（Info.productVersion）
//   - frontend/package.json（version）
// 另外 frontend/package-lock.json 顶层 version 也同步（npm 会跟着 package.json 写，这里一并校验）。

import (
	"encoding/json"
	"os"
	"regexp"
	"testing"
)

func readJSONFile(t *testing.T, path string, dst any) {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("读 %s 失败：%v", path, err)
	}
	if err := json.Unmarshal(raw, dst); err != nil {
		t.Fatalf("解析 %s 失败：%v", path, err)
	}
}

func TestVersionMatchesWailsJSON(t *testing.T) {
	// 1) version.go 的常量本身
	if version == "" {
		t.Fatal("version.go 里 const version 是空的")
	}
	if !regexp.MustCompile(`^\d+\.\d+\.\d+$`).MatchString(version) {
		t.Fatalf("version.go 的 version=%q 不是 x.y.z 形式", version)
	}

	// 2) wails.json → Info.productVersion
	var wails struct {
		Info struct {
			ProductVersion string `json:"productVersion"`
		} `json:"Info"`
	}
	readJSONFile(t, "wails.json", &wails)
	if wails.Info.ProductVersion != version {
		t.Errorf("版本不一致：version.go=%q，wails.json Info.productVersion=%q（应改成 %q）",
			version, wails.Info.ProductVersion, version)
	}

	// 3) frontend/package.json → version
	var pkg struct {
		Version string `json:"version"`
	}
	readJSONFile(t, "frontend/package.json", &pkg)
	if pkg.Version != version {
		t.Errorf("版本不一致：version.go=%q，frontend/package.json version=%q（应改成 %q）",
			version, pkg.Version, version)
	}

	// 4) frontend/package-lock.json 顶层 version（保持和 package.json 一致，避免 npm ci 困惑）
	var lock struct {
		Version  string `json:"version"`
		Packages map[string]struct {
			Version string `json:"version"`
		} `json:"packages"`
	}
	readJSONFile(t, "frontend/package-lock.json", &lock)
	if lock.Version != version {
		t.Errorf("版本不一致：version.go=%q，frontend/package-lock.json version=%q（应改成 %q）",
			version, lock.Version, version)
	}
	if root, ok := lock.Packages[""]; ok && root.Version != version {
		t.Errorf("版本不一致：version.go=%q，frontend/package-lock.json packages[\"\"].version=%q（应改成 %q）",
			version, root.Version, version)
	}
}
