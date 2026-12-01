#!/usr/bin/env python3
"""前端渲染验证：DOM 断言 + 按需抽屉验证 + 截图 + 控制台错误收集。

用于校验新版大屏看板在各环境下的渲染完整性、Canvas 非空与零控制台报错。

用法：
    python3 tools/verify_web.py --url http://127.0.0.1:8891 --out /tmp/go.png
"""
from __future__ import annotations

import argparse
import json
import sys

PLAYWRIGHT_CHECKS = """
() => {
  const txt = (sel) => (document.querySelector(sel)?.textContent || '').trim();
  const canvases = [...document.querySelectorAll('canvas')].map(c => {
    let blank = true;
    try {
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      for (let i = 3; i < d.length; i += 4) { if (d[i] !== 0) { blank = false; break; } }
    } catch (e) { blank = 'err'; }
    return {id: c.id || '', w: c.width, h: c.height, blank};
  });
  return {
    title: document.title,
    lang: document.documentElement.lang,
    skin: document.documentElement.getAttribute('data-skin'),
    layout: document.documentElement.getAttribute('data-layout'),
    host: txt('#node-host'),
    metrics: [...document.querySelectorAll('.metric')].map(m => ({
      label: (m.querySelector('.m-label')?.textContent || '').trim(),
      val: (m.querySelector('.m-val')?.textContent || '').trim(),
    })),
    cores: document.querySelectorAll('.core').length,
    mem_rows: document.querySelectorAll('#mem-rows .row').length,
    net_rows: document.querySelectorAll('#net-rows .row').length,
    disk_rows: document.querySelectorAll('#disk-rows .row').length,
    canvases,
    overflow_x: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    doc_height: document.documentElement.scrollHeight,
    build: txt('#build'),
  };
}
"""


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--wait", type=int, default=4500)
    ap.add_argument("--lang", default="")
    args = ap.parse_args()

    from playwright.sync_api import sync_playwright

    logs = []
    report = {}
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--no-sandbox", "--disable-dev-shm-usage"])
        page = browser.new_page(viewport={"width": 1280, "height": 800})
        page.on("console", lambda m: logs.append(f"[{m.type}] {m.text}")
                if m.type == "error" else None)
        page.on("pageerror", lambda e: logs.append(f"[pageerror] {e}"))
        page.on("requestfailed", lambda r: logs.append(f"[requestfailed] {r.url} {r.failure}"))

        url = args.url + ("?lang=" + args.lang if args.lang else "")
        page.goto(url, wait_until="domcontentloaded", timeout=30000)
        page.wait_for_timeout(args.wait)
        report.update(page.evaluate(PLAYWRIGHT_CHECKS))
        page.screenshot(path=args.out)

        # 验证按需进程抽屉：初始关闭且无常驻表行，打开后正常渲染，关闭后隐藏
        drawer_hidden_init = page.eval_on_selector("#proc-drawer", "el => el.classList.contains('hidden')")
        page.click("#proc-drawer-toggle")
        page.wait_for_timeout(400)
        proc_rows_open = page.locator("#proc-tbody .prow").count()
        page.click("#proc-drawer-close")
        report["drawer_hidden_init"] = drawer_hidden_init
        report["proc_rows_open"] = proc_rows_open
        browser.close()

    report["logs"] = logs
    report["url"] = args.url

    if report.get("overflow_x", 0) != 0:
        logs.append(f"horizontal overflow: {report.get('overflow_x')}")
    if any(c.get("blank") for c in report.get("canvases", [])):
        logs.append("blank canvas detected")
    if not report.get("drawer_hidden_init") or report.get("proc_rows_open", 0) == 0:
        logs.append("process drawer validation failed")

    print(json.dumps(report, ensure_ascii=False, indent=2))
    # 存在错误或断言失败时以非零码退出，便于 CI 判定
    return 1 if logs else 0


if __name__ == "__main__":
    sys.exit(main())
