package server

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func testWebFS() fstest.MapFS {
	return fstest.MapFS{
		"index.html": {Data: []byte("<html><title>__VERSION__</title><script src=\"/static/app.js?v=__BUILD__\"></script></html>")},
		"app.js":     {Data: []byte("console.log('wpal');")},
	}
}

func TestStaticHandlerAcceptsGzipNegotiation(t *testing.T) {
	h := newStaticHandler(testWebFS())

	// 1. 不带 Accept-Encoding 时返回明文且不含 Content-Encoding: gzip
	reqPlain := httptest.NewRequest(http.MethodGet, "/", nil)
	recPlain := httptest.NewRecorder()
	h.ServeHTTP(recPlain, reqPlain)

	if recPlain.Code != http.StatusOK {
		t.Fatalf("期望 200，得到 %d", recPlain.Code)
	}
	if ce := recPlain.Header().Get("Content-Encoding"); ce != "" {
		t.Fatalf("未声明 Accept-Encoding 时不应返回 Content-Encoding=%q", ce)
	}
	bodyPlain := recPlain.Body.String()
	if strings.Contains(bodyPlain, "__BUILD__") || strings.Contains(bodyPlain, "__VERSION__") {
		t.Fatalf("首页占位符未被替换: %q", bodyPlain)
	}
	if !strings.Contains(bodyPlain, "?v="+h.buildID) {
		t.Fatalf("首页未包含 buildID %q: %q", h.buildID, bodyPlain)
	}

	// 2. 带 Accept-Encoding: gzip 时返回可解压的 gzip 响应
	reqGzip := httptest.NewRequest(http.MethodGet, "/static/app.js", nil)
	reqGzip.Header.Set("Accept-Encoding", "gzip, deflate, br")
	recGzip := httptest.NewRecorder()
	h.ServeHTTP(recGzip, reqGzip)

	if recGzip.Code != http.StatusOK {
		t.Fatalf("期望 200，得到 %d", recGzip.Code)
	}
	if ce := recGzip.Header().Get("Content-Encoding"); ce != "gzip" {
		t.Fatalf("声明 gzip 时期望 Content-Encoding=gzip，得到 %q", ce)
	}
	gr, err := gzip.NewReader(bytes.NewReader(recGzip.Body.Bytes()))
	if err != nil {
		t.Fatalf("解压 gzip 响应失败: %v", err)
	}
	defer gr.Close()
	rawJS, err := io.ReadAll(gr)
	if err != nil {
		t.Fatalf("读取解压内容失败: %v", err)
	}
	if string(rawJS) != "console.log('wpal');" {
		t.Fatalf("解压后的 JS 内容不匹配: %q", string(rawJS))
	}
}

func TestStaticHandlerNotFoundAndHeadless(t *testing.T) {
	h := newStaticHandler(testWebFS())

	for _, path := range []string{"/static/../index.html", "/static/missing.js", "/app.js"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusNotFound {
			t.Errorf("路径 %q 期望 404，得到 %d", path, rec.Code)
		}
	}

	headless := newStaticHandler(nil)
	rec := httptest.NewRecorder()
	headless.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "headless mode") {
		t.Fatalf("headless 首页异常: code=%d body=%q", rec.Code, rec.Body.String())
	}
}
