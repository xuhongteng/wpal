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
alerts:
  cpu: { warn: 70, crit: 90, hold: 10s, recover: 5s }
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
	if c.Alerts.CPU.Warn != 70 || c.Alerts.CPU.Crit != 90 {
		t.Errorf("告警阈值不对: %+v", c.Alerts.CPU)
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

func TestValidateRejectsBadThresholds(t *testing.T) {
	c := Default()
	c.Alerts.CPU.Crit = 10 // crit < warn
	if err := c.validate(); err == nil {
		t.Error("crit < warn 应报错")
	}
	c = Default()
	c.Alerts.Memory.Warn = 0
	if err := c.validate(); err == nil {
		t.Error("非正阈值应报错")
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

// TestThresholdDisabledSkipsValidation 验证显式关闭的规则不再强制校验阈值，
// 允许用户用 enabled: false 关掉不关心的告警。
func TestThresholdDisabledSkipsValidation(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "config.yaml")
	// swap 规则只写 enabled: false，不给 warn/crit
	body := `alerts:
  swap:
    enabled: false
`
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatalf("写配置失败: %v", err)
	}
	cfg, err := Load(path)
	if err != nil {
		t.Fatalf("关闭的规则不应导致校验失败: %v", err)
	}
	if cfg.Alerts.Swap.IsEnabled() {
		t.Fatal("swap 规则应处于关闭状态")
	}
	// 未显式配置的规则默认启用
	if !cfg.Alerts.CPU.IsEnabled() {
		t.Fatal("未配置 enabled 的规则应默认启用")
	}
}

func TestServerSwitchesAuthAndWebhook(t *testing.T) {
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
alerts:
  webhook:
    url: "https://example.com/hook"
    timeout: "8s"
    headers:
      X-Custom: "abc"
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
	if d, err := c.WebhookTimeoutDuration(); err != nil || d != 8*time.Second {
		t.Errorf("webhook timeout 不对: d=%v err=%v", d, err)
	}
	if c.Alerts.Webhook.Headers["X-Custom"] != "abc" {
		t.Errorf("webhook headers 不对: %+v", c.Alerts.Webhook.Headers)
	}

	// 环境变量覆盖开关
	t.Setenv("WPAL_SERVER_ENABLED", "true")
	t.Setenv("WPAL_WEB_UI", "1")
	t.Setenv("WPAL_AUTH_TOKEN", "env-token")
	t.Setenv("WPAL_WEBHOOK_URL", "http://127.0.0.1:9000/alert")
	t.Setenv("WPAL_WEBHOOK_TIMEOUT", "3s")

	c2, err := Load(path)
	if err != nil {
		t.Fatalf("环境变量覆盖后加载失败: %v", err)
	}
	if !c2.Server.IsEnabled() || !c2.Server.IsWebUIEnabled() || !c2.WebUIEnabled() {
		t.Fatal("环境变量应重新开启 server 与 web_ui")
	}
	if c2.Server.AuthToken != "env-token" || c2.Alerts.Webhook.URL != "http://127.0.0.1:9000/alert" {
		t.Fatalf("环境变量覆盖值不对: %+v %+v", c2.Server, c2.Alerts.Webhook)
	}
	if d, _ := c2.WebhookTimeoutDuration(); d != 3*time.Second {
		t.Errorf("webhook timeout 覆盖不对: %v", d)
	}
}

func TestValidateRejectsBadWebhookAndUnixListen(t *testing.T) {
	c := Default()
	c.Alerts.Webhook.URL = "ftp://invalid.example.com"
	if err := c.Validate(); err == nil {
		t.Error("非法 webhook scheme 应报错")
	}

	c2 := Default()
	c2.Server.Listen = "unix://"
	if err := c2.Validate(); err == nil {
		t.Error("空 unix:// 路径应报错")
	}
}
