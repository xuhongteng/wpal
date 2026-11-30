package server

import (
	"bytes"
	"compress/gzip"
	"crypto/sha1"
	"encoding/hex"
	"io"
	"io/fs"
	"net/http"
	"path"
	"sort"
	"strconv"
	"strings"

	"mon/internal/version"
)

// noCache 是所有动态响应统一使用的缓存头。
//
// 背景：静态资源若不带 Cache-Control，浏览器会按 Last-Modified 做启发式缓存，
// 导致前端改版后用户仍加载旧 CSS/JS（结构与脚本错配 → 页面崩）。
var noCache = map[string]string{
	"Cache-Control": "no-cache, no-store, must-revalidate",
	"Pragma":        "no-cache",
	"Expires":       "0",
}

type asset struct {
	body        []byte // gzip 压缩后的内容
	contentType string
	origSize    int
}

// staticHandler 提供前端静态资源。
//
// 所有文件在启动时读入内存并 gzip 压缩：前端约 1.1 MB（其中 ECharts 占 1 MB），
// 压缩后约 380 KB，直接省下约 700 KB 常驻内存；
// 对支持 gzip 的客户端直接下发压缩字节，对不支持的客户端（如原始 curl）按需解压。
type staticHandler struct {
	files     map[string]asset
	buildID   string
	indexBody []byte // 启动时已完成占位符替换并 gzip 压缩的首页缓存
}

// newStaticHandler 构造静态资源处理器。
func newStaticHandler(fsys fs.FS) *staticHandler {
	h := &staticHandler{files: map[string]asset{}}
	if fsys == nil {
		return h
	}
	_ = fs.WalkDir(fsys, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		raw, err := fs.ReadFile(fsys, p)
		if err != nil {
			return nil
		}
		h.files[p] = asset{
			body:        gzipBytes(raw),
			contentType: contentTypeOf(p),
			origSize:    len(raw),
		}
		return nil
	})
	h.buildID = buildID(h.files)
	// 首页的 __BUILD__ 与 __VERSION__ 在运行期内恒定不变，启动时替换一次即可。
	if a, ok := h.files["index.html"]; ok {
		html := strings.ReplaceAll(string(decompress(a.body)), "__BUILD__", h.buildID)
		html = strings.ReplaceAll(html, "__VERSION__", version.Get().Version)
		h.indexBody = gzipBytes([]byte(html))
	}
	return h
}

// gzipBytes 压缩内容；压缩失败时返回原文（保证不会因为压缩出错而丢内容）。
func gzipBytes(b []byte) []byte {
	var buf bytes.Buffer
	w, err := gzip.NewWriterLevel(&buf, gzip.BestSpeed)
	if err != nil {
		return b
	}
	if _, err := w.Write(b); err != nil {
		return b
	}
	if err := w.Close(); err != nil {
		return b
	}
	return buf.Bytes()
}

// buildID 按前端文件内容算指纹。文件一改，指纹必变，
// 配合 index.html 里的 ?v=<指纹> 可确保浏览器一定拉取新版本。
func buildID(files map[string]asset) string {
	names := make([]string, 0, len(files))
	for n := range files {
		names = append(names, n)
	}
	sort.Strings(names)

	h := sha1.New()
	for _, n := range names {
		h.Write([]byte(n))
		h.Write([]byte(files[n].contentType))
		h.Write(files[n].body)
	}
	return hex.EncodeToString(h.Sum(nil))[:8]
}

// contentTypeOf 按扩展名推断 Content-Type。
func contentTypeOf(p string) string {
	switch strings.ToLower(path.Ext(p)) {
	case ".html":
		return "text/html; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".js":
		return "application/javascript; charset=utf-8"
	case ".json":
		return "application/json; charset=utf-8"
	case ".svg":
		return "image/svg+xml"
	case ".png":
		return "image/png"
	case ".ico":
		return "image/x-icon"
	case ".woff2":
		return "font/woff2"
	default:
		return "application/octet-stream"
	}
}

// ServeHTTP 处理 / 与 /static/*。
func (h *staticHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if len(h.files) == 0 {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("Wpal is running in headless mode. Prometheus metrics are available at /metrics\n"))
		return
	}
	p := strings.TrimPrefix(r.URL.Path, "/")
	if p == "" || p == "index.html" {
		h.serveIndex(w, r)
		return
	}
	if strings.HasPrefix(p, "static/") {
		p = strings.TrimPrefix(p, "static/")
	} else {
		http.NotFound(w, r)
		return
	}
	a, ok := h.files[p]
	if !ok {
		http.NotFound(w, r)
		return
	}
	writeAsset(w, r, a.contentType, a.body)
}

// serveIndex 输出预先完成占位符替换的首页。
func (h *staticHandler) serveIndex(w http.ResponseWriter, r *http.Request) {
	if len(h.indexBody) == 0 {
		http.Error(w, "index.html not found", http.StatusInternalServerError)
		return
	}
	writeAsset(w, r, "text/html; charset=utf-8", h.indexBody)
}

// acceptsGzip 判断客户端请求头是否声明支持 gzip 压缩编码。
func acceptsGzip(r *http.Request) bool {
	ae := strings.ToLower(r.Header.Get("Accept-Encoding"))
	for _, part := range strings.Split(ae, ",") {
		enc := strings.TrimSpace(strings.SplitN(part, ";", 2)[0])
		if enc == "gzip" {
			return true
		}
	}
	return false
}

// writeAsset 依据 Accept-Encoding 协商响应体，避免对未声明支持 gzip 的客户端返回压缩乱码。
func writeAsset(w http.ResponseWriter, r *http.Request, contentType string, gzBody []byte) {
	for k, v := range noCache {
		w.Header().Set(k, v)
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Vary", "Accept-Encoding")

	payload := gzBody
	if acceptsGzip(r) {
		w.Header().Set("Content-Encoding", "gzip")
	} else {
		payload = decompress(gzBody)
	}
	w.Header().Set("Content-Length", itoa(len(payload)))
	_, _ = w.Write(payload)
}

// decompress 用于取回原始文本（当客户端未接受 gzip 时使用）。
func decompress(b []byte) []byte {
	r, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		return b
	}
	defer r.Close()
	out, err := io.ReadAll(r)
	if err != nil {
		return b
	}
	return out
}

func itoa(n int) string { return strconv.Itoa(n) }
