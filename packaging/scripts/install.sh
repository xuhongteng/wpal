#!/bin/sh
# wpal 一键安装脚本（Linux / macOS）
#
# 用法：
#   curl -fsSL https://raw.githubusercontent.com/xuhongteng/wpal/main/packaging/scripts/install.sh | sh
#
# 环境变量：
#   WPAL_VERSION   指定版本（默认最新 release，如 1.0.0）
#   WPAL_PREFIX    安装前缀（默认 /usr/local）
#   WPAL_REPO      GitHub 仓库（默认 xuhongteng/wpal）

set -eu

REPO="${WPAL_REPO:-xuhongteng/wpal}"
PREFIX="${WPAL_PREFIX:-/usr/local}"
VERSION="${WPAL_VERSION:-latest}"

case "$(uname -s)" in
    Linux)  OS=linux ;;
    Darwin) OS=darwin ;;
    *) echo "不支持的操作系统: $(uname -s)" >&2; exit 1 ;;
esac

case "$(uname -m)" in
    x86_64|amd64)  ARCH=amd64 ;;
    aarch64|arm64) ARCH=arm64 ;;
    i386|i686)     ARCH=386 ;;
    *) echo "不支持的架构: $(uname -m)" >&2; exit 1 ;;
esac

if [ "$OS" = "darwin" ] && [ "$ARCH" = "386" ]; then
    echo "不支持的平台组合: darwin/386" >&2
    exit 1
fi

if [ "$VERSION" = "latest" ]; then
    LATEST_URL="$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/${REPO}/releases/latest")"
    VERSION="${LATEST_URL##*/v}"
    if [ -z "$VERSION" ] || [ "$VERSION" = "$LATEST_URL" ]; then
        echo "无法自动解析最新版本号，请设置 WPAL_VERSION=x.y.z 后重试" >&2
        exit 1
    fi
else
    VERSION="${VERSION#v}"
fi

ARCHIVE="wpal_${VERSION}_${OS}_${ARCH}.tar.gz"
BASE_URL="https://github.com/${REPO}/releases/download/v${VERSION}"
URL="${BASE_URL}/${ARCHIVE}"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "下载 $URL"
curl -fsSL "$URL" -o "$TMP/${ARCHIVE}"
curl -fsSL "${BASE_URL}/checksums.txt" -o "$TMP/checksums.txt"

EXPECTED="$(awk -v f="${ARCHIVE}" '$2 == f {print $1; exit}' "$TMP/checksums.txt")"
[ -n "$EXPECTED" ] || { echo "checksums.txt 中未找到 ${ARCHIVE}" >&2; exit 1; }

if command -v sha256sum >/dev/null 2>&1; then
    ACTUAL="$(sha256sum "$TMP/${ARCHIVE}" | awk '{print $1}')"
elif command -v shasum >/dev/null 2>&1; then
    ACTUAL="$(shasum -a 256 "$TMP/${ARCHIVE}" | awk '{print $1}')"
else
    echo "缺少 sha256sum 或 shasum，无法校验安装包完整性" >&2
    exit 1
fi

if [ "$ACTUAL" != "$EXPECTED" ]; then
    echo "SHA256 校验失败: 期望 ${EXPECTED}，实际 ${ACTUAL}" >&2
    exit 1
fi

tar -xzf "$TMP/${ARCHIVE}" -C "$TMP"

BIN="$TMP/wpal"
[ -f "$BIN" ] || { echo "压缩包内未找到 wpal 可执行文件" >&2; exit 1; }

if [ "$(id -u)" -ne 0 ]; then
    echo "需要 root 权限（安装到 $PREFIX 并注册 systemd 服务）" >&2
    exit 1
fi

echo "安装到 $PREFIX/bin/wpal"
mkdir -p "$PREFIX/bin"
install -m 0755 "$BIN" "$PREFIX/bin/wpal"

if [ "$OS" = "linux" ] && [ -d /etc/systemd/system ]; then
    sed "s|ExecStart=/usr/bin/wpal|ExecStart=${PREFIX}/bin/wpal|" \
        "$TMP/systemd/wpal.service" > /etc/systemd/system/wpal.service
    chmod 0644 /etc/systemd/system/wpal.service

    if ! id wpal >/dev/null 2>&1; then
        useradd --system --no-create-home --shell /usr/sbin/nologin wpal
    fi
    mkdir -p /etc/wpal /var/lib/wpal
    if [ ! -f /etc/wpal/config.yaml ]; then
        install -m 0644 "$TMP/debian/config.yaml" /etc/wpal/config.yaml
    fi
    chown -R wpal:wpal /var/lib/wpal

    systemctl daemon-reload
    systemctl enable wpal
    systemctl restart wpal
    echo "已注册并启动 systemd 服务：systemctl status wpal"
    echo "默认监听 127.0.0.1:8891，如需对外请用 nginx 反代"
else
    echo "已安装。运行 'wpal' 启动服务。"
fi

"$PREFIX/bin/wpal" --version
