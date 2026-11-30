package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"mon/internal/alerts"
	"mon/internal/history"
	"mon/internal/sampler"
)

func newTestAuthServer(token string) *Server {
	smp := sampler.New(nil, 0, 0, nil, history.NewMemoryEventStore(10), alerts.New(nil))
	return New(smp, nil, history.NewMemoryEventStore(10), testWebFS(), Options{
		AuthToken: token,
	})
}

func TestAuthDisabledAllowsAnonymous(t *testing.T) {
	srv := newTestAuthServer("")
	for _, path := range []string{"/api/health", "/api/snapshot", "/metrics", "/"} {
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusOK {
			t.Errorf("未开启鉴权时 %s 期望 200，得到 %d", path, rec.Code)
		}
	}
}

func TestAuthProtectsEndpointsExceptHealth(t *testing.T) {
	const secret = "wpal-secret-123"
	srv := newTestAuthServer(secret)

	// 1. /api/health 保持匿名可达供探活使用
	recHealth := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recHealth, httptest.NewRequest(http.MethodGet, "/api/health", nil))
	if recHealth.Code != http.StatusOK {
		t.Fatalf("/api/health 应匿名放行，得到 %d", recHealth.Code)
	}

	// 2. 缺失或错误令牌访问受保护接口返回 401
	for _, path := range []string{"/", "/api/snapshot", "/api/history", "/api/events", "/api/procs", "/metrics", "/ws/stream"} {
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("未认证访问 %s 期望 401，得到 %d", path, rec.Code)
		}
		if rec.Header().Get("WWW-Authenticate") == "" {
			t.Errorf("访问 %s 返回 401 时应附带 WWW-Authenticate 头", path)
		}
	}

	// 3. Bearer / Basic / X-Wpal-Token 均可放行
	reqBearer := httptest.NewRequest(http.MethodGet, "/metrics", nil)
	reqBearer.Header.Set("Authorization", "Bearer "+secret)
	recBearer := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recBearer, reqBearer)
	if recBearer.Code != http.StatusOK {
		t.Errorf("Bearer 鉴权失败: %d", recBearer.Code)
	}

	reqBasic := httptest.NewRequest(http.MethodGet, "/api/snapshot", nil)
	reqBasic.SetBasicAuth("wpal", secret)
	recBasic := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recBasic, reqBasic)
	if recBasic.Code != http.StatusOK {
		t.Errorf("Basic 鉴权失败: %d", recBasic.Code)
	}

	reqHeader := httptest.NewRequest(http.MethodGet, "/api/events", nil)
	reqHeader.Header.Set("X-Wpal-Token", secret)
	recHeader := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recHeader, reqHeader)
	if recHeader.Code != http.StatusOK {
		t.Errorf("X-Wpal-Token 鉴权失败: %d", recHeader.Code)
	}

	// 4. 浏览器通过 ?token= 访问首页应种下 HttpOnly Cookie 并重定向去除敏感参数
	recQuery := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recQuery, httptest.NewRequest(http.MethodGet, "/?token="+secret+"&lang=en", nil))
	if recQuery.Code != http.StatusFound {
		t.Fatalf("首页 ?token= 期望 302 重定向，得到 %d", recQuery.Code)
	}
	if loc := recQuery.Header().Get("Location"); loc != "/?lang=en" {
		t.Fatalf("重定向地址应去掉 token 参数，得到 %q", loc)
	}
	cookies := recQuery.Result().Cookies()
	if len(cookies) == 0 || cookies[0].Name != authCookieName || cookies[0].Value != secret || !cookies[0].HttpOnly {
		t.Fatalf("未正确下发 HttpOnly Cookie: %+v", cookies)
	}

	// 5. 携带 Cookie 后续访问受保护路径与静态页均放行
	reqCookie := httptest.NewRequest(http.MethodGet, "/", nil)
	reqCookie.AddCookie(cookies[0])
	recCookie := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recCookie, reqCookie)
	if recCookie.Code != http.StatusOK || !strings.Contains(recCookie.Body.String(), "app.js") {
		t.Fatalf("Cookie 访问首页失败: code=%d body=%q", recCookie.Code, recCookie.Body.String())
	}
}
