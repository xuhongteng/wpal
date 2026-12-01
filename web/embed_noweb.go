//go:build noweb

package web

import "io/fs"

// Sub 在 noweb 编译模式下不嵌入任何前端静态资源，产出极致精简的纯探针二进制。
func Sub() fs.FS { return nil }
