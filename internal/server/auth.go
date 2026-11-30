package server

import (
	"crypto/subtle"
	"net/http"
	"strings"
)

const authCookieName = "wpal_token"

// matchToken 使用常量时间比较校验令牌，避免时序侧信道。
func matchToken(got, want string) bool {
	if want == "" || len(got) != len(want) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(got), []byte(want)) == 1
}

// extractToken 按优先级从请求中提取访问令牌，并标记是否来自 URL 查询参数。
func extractToken(r *http.Request) (token string, fromQuery bool) {
	if auth := r.Header.Get("Authorization"); auth != "" {
		if len(auth) > 7 && strings.EqualFold(auth[:7], "Bearer ") {
			return strings.TrimSpace(auth[7:]), false
		}
	}
	if user, pass, ok := r.BasicAuth(); ok {
		if pass != "" {
			return pass, false
		}
		if user != "" {
			return user, false
		}
	}
	if tok := r.Header.Get("X-Wpal-Token"); tok != "" {
		return tok, false
	}
	if c, err := r.Cookie(authCookieName); err == nil && c.Value != "" {
		return c.Value, false
	}
	if tok := r.URL.Query().Get("token"); tok != "" {
		return tok, true
	}
	return "", false
}

// withAuth 为需要受保护的路由提供可选轻量令牌鉴权。
//
// 未配置 AuthToken 时直接透传，保持零配置开箱体验；
// 配置后支持 Bearer、Basic Auth、X-Wpal-Token、Cookie 以及首跳 ?token= 登录换取 HttpOnly Cookie。
func (s *Server) withAuth(next http.Handler) http.Handler {
	if s.opts.AuthToken == "" {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tok, fromQuery := extractToken(r)
		if !matchToken(tok, s.opts.AuthToken) {
			w.Header().Set("WWW-Authenticate", `Basic realm="Wpal"`)
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}
		// 浏览器通过 ?token= 访问看板首页时写入 HttpOnly Cookie 并重定向去掉 URL 中的敏感参数，
		// 后续静态资源与 WebSocket 同源请求即可自动携带 Cookie，无需在前端脚本里暴露令牌。
		if fromQuery && r.Method == http.MethodGet && s.isBrowserPagePath(r.URL.Path) {
			cookiePath := strings.TrimSuffix(s.opts.BasePath, "/") + "/"
			http.SetCookie(w, &http.Cookie{
				Name:     authCookieName,
				Value:    s.opts.AuthToken,
				Path:     cookiePath,
				HttpOnly: true,
				SameSite: http.SameSiteStrictMode,
			})
			q := r.URL.Query()
			q.Del("token")
			target := r.URL.Path
			if encoded := q.Encode(); encoded != "" {
				target += "?" + encoded
			}
			http.Redirect(w, r, target, http.StatusFound)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) isBrowserPagePath(p string) bool {
	base := strings.TrimSuffix(s.opts.BasePath, "/")
	if base != "" {
		p = strings.TrimPrefix(p, base)
	}
	return !strings.HasPrefix(p, "/api/") && !strings.HasPrefix(p, "/ws/") && p != "/metrics"
}
