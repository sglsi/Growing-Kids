#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""D-380 MiniTest 云测用例：专注编辑实验页（v2a）真机验证。

用例前提（提交任务时配置，缺一不可）：
  1. 「编译模式配置」填：pages/focus-edit/index
  2. 小程序版本选「开发中版本」（跑测前用开发者工具点一次「预览」生成最新预览版，跑测期间不要重复预览）
  3. 开发者账号选生成预览版的那个微信账号

验证目标（对应 C3y-实验里模拟器复现不了的三样 + 既有 8 步自测）：
  test_01_mock_selftest   真机运行时跑页内 8 步自测（R/S1~S6），验证 v2a 状态链在真机 JS 环境成立
  test_02_real_keyboard   真实点框 → 系统真键盘弹起 → 验证 adjustPosition=false 下页面不被顶起（scroll_y=0）
                          且框高 = winH − 48 − kbH − 46 − 8 精确让位
  test_03_real_tap        键盘态再点框（中心）→ 验证不误开面板、键盘高度不变、页面不滚（真实点框类风险）
"""
import time

import minium


FE_PAGE = "pages/focus-edit/index"
EVAL_CHANNEL = "function(){ return globalThis.__feMock ? 'ok' : 'missing' }"
EVAL_GEOM = "function(){ return globalThis.__feMock ? globalThis.__feMock.geom() : null }"
EVAL_RESET = (
    "function(){ if (globalThis.__feMock) { globalThis.__feMock.hide();"
    " globalThis.__feMock.back(); return 'ok' } return 'missing' }"
)


class FocusEditCase(minium.MiniTest):
    @staticmethod
    def _unwrap(v):
        """剥掉 minium evaluate 的返回信封 {'id':..., 'result': {...}}（首跑取证：云测返回带信封）。

        只剥纯信封层（键集 ⊆ {id, result}），业务 dict（geom/status 等含其它键）原样通过。
        """
        while isinstance(v, dict) and "result" in v and set(v.keys()) <= {"id", "result"}:
            v = v["result"]
        return v

    def _eval(self, func, timeout=15):
        """轮询执行 evaluate（页面/通道未就绪时重试），失败返回 None。"""
        deadline = time.time() + timeout
        last_err = None
        while time.time() < deadline:
            try:
                return self._unwrap(self.app.evaluate(func, sync=True))
            except Exception as e:  # noqa: BLE001 云测环境异常类型不定
                last_err = e
                time.sleep(0.5)
        self.logger.warning("evaluate 超时 %ss: %s (last_err=%s)", timeout, func, last_err)
        return None

    def _dump_trace(self, tag):
        """把页内 trace 尾部打到用例日志，云测报告里可查证据。"""
        try:
            t = self._unwrap(self.app.evaluate(
                "function(){ return globalThis.__feMock ? globalThis.__feMock.trace() : '' }",
                sync=True,
            ))
            if isinstance(t, str) and t:
                lines = t.strip().splitlines()
                self.logger.info("[%s] trace 尾部 %d 行:", tag, min(len(lines), 40))
                for ln in lines[-40:]:
                    self.logger.info("  %s", ln)
        except Exception as e:  # noqa: BLE001
            self.logger.warning("[%s] trace 读取失败: %s", tag, e)

    def setUp(self):
        super().setUp()
        # 等编译模式拉起的实验页与自动化通道就绪
        ok = self._eval(EVAL_CHANNEL, timeout=30)
        self.assertEqual(ok, "ok", "实验页 __feMock 通道未就绪（检查编译模式配置是否为 %s）" % FE_PAGE)

    # ── TC1：真机运行 8 步自测（R 复位 / S1 几何 / S2 文末兜底 / S3 锚定 / S4a 插入 / S4b 回删 / S5 光标保留 / S6 复原） ──
    def test_01_mock_selftest(self):
        started = self._eval(
            "function(){ return globalThis.__feMock ? globalThis.__feMock.runTest() : 'missing' }"
        )
        self.assertEqual(started, "started", "自测未能启动: %s" % started)
        results = None
        # 自测内部多处 sleep，全跑约 6~10s，轮询上限 40s
        for _ in range(80):
            time.sleep(0.5)
            st = self._eval(
                "function(){ return globalThis.__feMock ? globalThis.__feMock.status() : null }",
                timeout=5,
            )
            if isinstance(st, dict) and st.get("done") and not st.get("running"):
                results = self._eval(
                    "function(){ return globalThis.__feMock.results() }", timeout=5
                )
                break
        self.assertIsNotNone(results, "自测未在 40s 内完成")
        if any(not r.get("ok") for r in results):
            self._dump_trace("TC1-FAIL")  # 失败先落 trace 再断言，报告里必有证据
        for r in results:
            self.assertTrue(
                r.get("ok"),
                "%s FAIL: %s" % (r.get("name"), r.get("detail")),
            )
        self._dump_trace("TC1")

    # ── TC2：真实点框 → 真键盘弹起 → adjustPosition=false 不顶页面 + 框高精确让位 ──
    def test_02_real_keyboard_geometry(self):
        self._eval(EVAL_RESET, timeout=5)
        time.sleep(1.0)
        ta = self.page.get_element("textarea")  # 云测 minium 1.6.2 不支持 timeout 参数（首跑取证 TypeError）
        self.assertIsNotNone(ta, "找不到 <textarea>（实验页键盘态应有且仅有一个）")
        ta.tap()  # 真机：真实点框，系统软键盘弹起
        time.sleep(3.0)  # 等真键盘弹起 + onKeyboardHeightChange 上报 + 布局收缩
        g = self._eval(EVAL_GEOM, timeout=5)
        self.assertIsNotNone(g, "geom() 读取失败")
        self.assertGreater(
            g.get("kbH", 0), 0, "真键盘高度未上报（kbH=%s）——若报告截图键盘已弹起，"
            "说明 onKeyboardHeightChange→reportKeyboardHeight 管线在真机断链" % g
        )
        expect_box = g.get("winH", 0) - 48 - g.get("kbH", 0) - 46 - 8
        self.assertEqual(
            g.get("boxH"), expect_box,
            "键盘态框高不符 box=%s 期望=%s（win=%s kb=%s）"
            % (g.get("boxH"), expect_box, g.get("winH"), g.get("kbH")),
        )
        self.assertEqual(
            round(self.page.scroll_y or 0), 0,
            "页面被原生顶起 scroll_y=%s（adjustPosition=false 失效）" % self.page.scroll_y,
        )
        self.app.call_wx_method("hideKeyboard")
        time.sleep(1.5)
        g2 = self._eval(EVAL_GEOM, timeout=5)
        self.assertEqual(g2.get("kbH"), 0, "hideKeyboard 后键盘未收 kbH=%s" % g2.get("kbH"))
        self._dump_trace("TC2")

    # ── TC3：键盘态真实再点框（element.tap=点框中心）→ 不误开面板 / 键盘稳定 / 页面不滚 ──
    def test_03_real_tap_no_reset(self):
        ta = self.page.get_element("textarea")
        self.assertIsNotNone(ta, "找不到 <textarea>")
        ta.tap()
        time.sleep(3.0)
        g = self._eval(EVAL_GEOM, timeout=5)
        self.assertIsNotNone(g, "geom() 读取失败")
        self.assertGreater(g.get("kbH", 0), 0, "真键盘未弹起 kbH=%s" % g)
        kb_before = g.get("kbH")
        ta.tap()  # 键盘开着再点一次框
        time.sleep(1.5)
        g2 = self._eval(EVAL_GEOM, timeout=5)
        self.assertIsNotNone(g2, "geom() 读取失败")
        self.assertFalse(bool(g2.get("open")), "点框误开符号面板 open=%s" % g2)
        self.assertEqual(
            g2.get("kbH"), kb_before,
            "点框后键盘高度变化 %s→%s（甩顶/重排风险）" % (kb_before, g2.get("kbH")),
        )
        self.assertEqual(
            round(self.page.scroll_y or 0), 0,
            "点框后页面滚动位置异常 scroll_y=%s" % self.page.scroll_y,
        )
        self.app.call_wx_method("hideKeyboard")
        time.sleep(1.5)
        self._dump_trace("TC3")
