package config

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestDefaultIsValid(t *testing.T) {
	c := Default()
	if err := c.validate(); err != nil {
		t.Fatalf("默认配置应合法: %v", err)
	}
}

func TestLoadYAML(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "config.yaml")
	body := `
server:
  listen: "0.0.0.0:9999"
  base_path: "/monitor"
collect:
  interval: 2s
  top_processes: 8
history:
  enabled: false
  retain: 24h
  data_dir: "/var/lib/wpal"
`
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	c, err := Load(path)
	if err != nil {
		t.Fatalf("加载失败: %v", err)
	}
	if c.Server.Listen != "0.0.0.0:9999" {
		t.Errorf("listen 不对: %s", c.Server.Listen)
	}
	if c.Server.BasePath != "/monitor" {
		t.Errorf("base_path 不对: %s", c.Server.BasePath)
	}
	if c.Collect.TopProcesses != 8 {
		t.Errorf("top_processes 不对: %d", c.Collect.TopProcesses)
	}
	if d, _ := c.CollectDuration(); d != 2*time.Second {
		t.Errorf("采样周期不对: %v", d)
	}
	if d, _ := c.RetainDuration(); d != 24*time.Hour {
		t.Errorf("留存时长不对: %v", d)
	}
}

func TestEnvOverridesFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "config.yaml")
	if err := os.WriteFile(path, []byte("server:\n  listen: \"1.2.3.4:1\"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WPAL_LISTEN", "127.0.0.1:8888")
	c, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if c.Server.Listen != "127.0.0.1:8888" {
		t.Errorf("环境变量应覆盖文件，得到 %s", c.Server.Listen)
	}
}

// 老名字 LITESIGHT_* 仍然可用，保证改名后旧部署不被打断。
func TestLegacyEnvFallback(t *testing.T) {
	t.Setenv("LITESIGHT_LISTEN", "127.0.0.1:8889")
	c, err := Load("")
	if err != nil {
		t.Fatal(err)
	}
	if c.Server.Listen != "127.0.0.1:8889" {
		t.Errorf("旧环境变量应继续生效，得到 %s", c.Server.Listen)
	}
}

// WPAL_* 优先于 LITESIGHT_*。
func TestEnvPrefersWpalOverLegacy(t *testing.T) {
	t.Setenv("LITESIGHT_LISTEN", "127.0.0.1:8889")
	t.Setenv("WPAL_LISTEN", "127.0.0.1:8890")
	c, err := Load("")
	if err != nil {
		t.Fatal(err)
	}
	if c.Server.Listen != "127.0.0.1:8890" {
		t.Errorf("WPAL_* 应优先，得到 %s", c.Server.Listen)
	}
}

func TestHistoryCapacity(t *testing.T) {
	c := Default()
	c.History.Retain = "168h"
	c.History.PersistInterval = "10s"
	// 7 天 / 10 秒 = 60480 条，加上一点余量
	if n := c.HistoryCapacity(); n < 60000 || n > 70000 {
		t.Errorf("容量估算不对: %d", n)
	}
}

func TestServerSwitchesAndAuth(t *testing.T) {
	def := Default()
	if !def.Server.IsEnabled() || !def.Server.IsWebUIEnabled() || !def.WebUIEnabled() {
		t.Fatal("默认配置下应启用 HTTP 服务与 WebUI")
	}

	dir := t.TempDir()
	path := filepath.Join(dir, "config.yaml")
	body := `
server:
  enabled: false
  web_ui: false
  listen: "unix:///tmp/wpal-test.sock"
  auth_token: "secret-from-file"
`
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	c, err := Load(path)
	if err != nil {
		t.Fatalf("加载配置失败: %v", err)
	}
	if c.Server.IsEnabled() || c.Server.IsWebUIEnabled() || c.WebUIEnabled() {
		t.Fatalf("应关闭 server 与 web_ui: enabled=%v webui=%v", c.Server.IsEnabled(), c.Server.IsWebUIEnabled())
	}
	if c.Server.AuthToken != "secret-from-file" {
		t.Errorf("auth_token 不对: %q", c.Server.AuthToken)
	}

	t.Setenv("WPAL_SERVER_ENABLED", "true")
	t.Setenv("WPAL_WEB_UI", "1")
	t.Setenv("WPAL_AUTH_TOKEN", "env-token")

	c2, err := Load(path)
	if err != nil {
		t.Fatalf("环境变量覆盖后加载失败: %v", err)
	}
	if !c2.Server.IsEnabled() || !c2.Server.IsWebUIEnabled() || !c2.WebUIEnabled() {
		t.Fatal("环境变量应重新开启 server 与 web_ui")
	}
	if c2.Server.AuthToken != "env-token" {
		t.Fatalf("环境变量 auth_token 覆盖值不对: %q", c2.Server.AuthToken)
	}
}

func TestValidateRejectsBadUnixListenAndLabels(t *testing.T) {
	c := Default()
	c.Server.Listen = "unix://"
	if err := c.Validate(); err == nil {
		t.Error("空 unix:// 路径应报错")
	}

	c2 := Default()
	c2.Agent.Labels = map[string]string{"bad-label": "1"}
	if err := c2.Validate(); err == nil {
		t.Error("非法 Prometheus 标签键名应报错")
	}
}
