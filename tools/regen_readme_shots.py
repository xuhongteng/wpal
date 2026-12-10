"""重新生成 README 使用的 5 套大屏风格截图。

以 1280×800 单屏驾驶舱分辨率依次切换赛博流体、全息星轨、量子动态、动能战术 HUD、极致简约，
等待实时曲线与 Canvas 视觉核稳定后写入 docs/images/。
"""
from __future__ import annotations

import argparse
import pathlib
import time
from playwright.sync_api import sync_playwright

REPO = pathlib.Path(__file__).resolve().parent.parent
OUT = REPO / "docs" / "images"

STYLES = [
    ("cyber-fluid", "style-cyber-fluid.png"),
    ("holo-orbit", "style-holo-orbit.png"),
    ("quantum", "style-quantum.png"),
    ("kinetic-hud", "style-kinetic-hud.png"),
    ("minimal", "style-minimal.png"),
]


def main() -> None:
    parser = argparse.ArgumentParser(description="重新生成 README 风格截图")
    parser.add_argument("--url", default="http://127.0.0.1:8891/", help="被截图的看板地址")
    args = parser.parse_args()

    OUT.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--no-sandbox", "--disable-dev-shm-usage"])
        ctx = browser.new_context(viewport={"width": 1280, "height": 800}, device_scale_factor=1)
        page = ctx.new_page()

        # 清空本地偏好并预留足够采样时长，确保底部 4 路实时波形充分展开
        page.goto(args.url, wait_until="domcontentloaded")
        page.evaluate("() => { localStorage.clear(); }")
        page.reload(wait_until="networkidle")
        time.sleep(5.0)

        for idx, (skin_id, filename) in enumerate(STYLES):
            if idx > 0:
                page.click("#skin-btn")
                page.click(f'[data-skin-id="{skin_id}"]')
                time.sleep(1.5)
            out_path = OUT / filename
            page.screenshot(path=str(out_path))
            print(f"OK {filename}")

        # 截完图恢复默认风格偏好，避免影响同一浏览器上下文
        page.evaluate("() => { localStorage.clear(); }")
        browser.close()


if __name__ == "__main__":
    main()
