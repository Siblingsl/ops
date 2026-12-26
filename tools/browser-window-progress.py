#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""docs/51 AI 浏览器三项能力原子任务并行开发进度标记工具（纯标准库，跨平台，安全无外部命令）。

用法示例：
  python tools/browser-window-progress.py --summary
  python tools/browser-window-progress.py --refresh-ready --summary
  python tools/browser-window-progress.py --task BW-06 --status DOING --agent agent-go-1 --note "开始编写 agent_window.go"
  python tools/browser-window-progress.py --task BW-06 --status VERIFYING --agent agent-go-1 \
      --note "定向单测本地全过" --evidence "go test ./internal/app -run TestAgentWindow: PASS"
  python tools/browser-window-progress.py --self-test

安全设计：
  1. os.mkdir 原子目录锁（跨进程/跨 Agent 有效），带超时上限与仅删自建文件的过期锁回收（绝不递归删目录）；
  2. 写回采用「同目录临时文件 + os.replace」原子替换，且仅替换目标任务的一行与 HANDOFF 注释块内部追加日志；
  3. 严禁任何任务 ID 匹配到 0 行或多行时写入，异常时原文件字节保持不变。
状态口径：TODO → READY（依赖 DONE/SKIPPED，由主窗口 refresh）→ DOING → VERIFYING（子智能体自测完）→ DONE（主窗口复验后）/ BLOCKED / SKIPPED。
"""
from __future__ import annotations

import argparse
import os
import sys
import tempfile
import time
from collections import Counter
from datetime import datetime
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DOC = REPO_ROOT / "docs" / "51-AI浏览器三项能力原子任务施工卡与进度看板.md"
DEFAULT_LOCK = REPO_ROOT / "docs" / ".locks" / "doc51-progress.lockdir"
ALLOWED_STATUSES = {"TODO", "READY", "DOING", "VERIFYING", "DONE", "BLOCKED", "SKIPPED"}
ROW_PREFIX = "| BW-"


class LockTimeoutError(RuntimeError):
    pass


def now_text() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M")


class DirectoryLock:
    """基于 os.mkdir 的原子互斥锁。锁目录内只自建 owner.txt，释放时仅删除该文件再 rmdir。"""

    def __init__(self, lock_dir: Path, timeout_sec: float = 20.0, stale_sec: float = 180.0) -> None:
        self.lock_dir = lock_dir
        self.timeout_sec = timeout_sec
        self.stale_sec = stale_sec
        self.acquired = False

    def __enter__(self) -> "DirectoryLock":
        self.lock_dir.parent.mkdir(parents=True, exist_ok=True)
        deadline = time.monotonic() + self.timeout_sec
        while True:
            try:
                os.mkdir(self.lock_dir)
                self.acquired = True
                try:
                    (self.lock_dir / "owner.txt").write_text(
                        f"pid={os.getpid()} ts={time.time()}\n", encoding="utf-8"
                    )
                except OSError:
                    pass
                return self
            except FileExistsError:
                # 过期锁回收：只删我们自己命名的 owner.txt，绝不碰未知文件，绝不递归删除
                try:
                    age = time.time() - self.lock_dir.stat().st_mtime
                    if age > self.stale_sec:
                        owner_file = self.lock_dir / "owner.txt"
                        if owner_file.exists():
                            os.remove(owner_file)
                        os.rmdir(self.lock_dir)
                        continue
                except OSError:
                    pass
                if time.monotonic() >= deadline:
                    raise LockTimeoutError(
                        f"等待文档进度锁超时（>{self.timeout_sec}s）：{self.lock_dir}。"
                        "请把进度写进交付汇报交由主窗口代标，不要强删正在使用的锁。"
                    )
                time.sleep(0.25)

    def __exit__(self, exc_type, exc, tb) -> None:
        if self.acquired:
            try:
                owner_file = self.lock_dir / "owner.txt"
                if owner_file.exists():
                    os.remove(owner_file)
                os.rmdir(self.lock_dir)
            except OSError as err:
                print(f"警告：释放进度锁时出现残留目录 {self.lock_dir}: {err}", file=sys.stderr)
            self.acquired = False


def parse_row_parts(line: str) -> list[str]:
    parts = line.rstrip("\n").split("|")
    if len(parts) != 11:
        raise ValueError(f"进度看板行必须是 9 列（10 个竖线分隔符），当前 {len(parts)-1} 列：{line[:80]}")
    return parts


def find_task_row(lines: list[str], task_id: str) -> tuple[int, list[str]]:
    matches: list[tuple[int, list[str]]] = []
    for idx, line in enumerate(lines):
        if line.startswith(ROW_PREFIX):
            parts = parse_row_parts(line)
            if parts[1].strip() == task_id:
                matches.append((idx, parts))
    if len(matches) != 1:
        raise ValueError(f"任务 {task_id} 在进度看板中匹配到 {len(matches)} 行（必须恰好 1 行）")
    return matches[0]


def load_tasks(lines: list[str]) -> dict[str, dict[str, str]]:
    tasks: dict[str, dict[str, str]] = {}
    for line in lines:
        if not line.startswith(ROW_PREFIX):
            continue
        parts = parse_row_parts(line)
        tid = parts[1].strip()
        tasks[tid] = {
            "id": tid,
            "status": parts[2].strip(),
            "wave": parts[3].strip(),
            "wo": parts[4].strip(),
            "title": parts[5].strip(),
            "deps": parts[6].strip(),
            "agent": parts[7].strip(),
            "updated": parts[8].strip(),
            "evidence": parts[9].strip(),
        }
    return tasks


def deps_of(task: dict[str, str]) -> list[str]:
    raw = task["deps"].strip()
    if not raw or raw in ("无", "-", "None"):
        return []
    out = []
    for token in raw.replace("、", ",").replace("，", ",").split(","):
        tid = token.strip()
        if tid:
            out.append(tid)
    return out


def write_lines_atomic(doc_path: Path, lines: list[str]) -> None:
    content = "".join(lines)
    fd, tmp_name = tempfile.mkstemp(prefix=doc_path.name + ".", suffix=".tmp", dir=str(doc_path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as f:
            f.write(content)
        os.replace(tmp_name, doc_path)
    finally:
        if os.path.exists(tmp_name):
            try:
                os.remove(tmp_name)
            except OSError:
                pass


def update_task(
    doc_path: Path,
    lock_dir: Path,
    task_id: str,
    status: str,
    agent: str,
    note: str,
    evidence: str,
) -> None:
    if status not in ALLOWED_STATUSES:
        raise ValueError(f"非法状态 {status}，允许值：{sorted(ALLOWED_STATUSES)}")
    if status == "DOING" and not agent.strip():
        raise ValueError("标为 DOING 时必须提供 --agent（领取人名称）")
    if status in ("VERIFYING", "DONE", "BLOCKED", "SKIPPED") and not note.strip() and not evidence.strip():
        raise ValueError(f"标为 {status} 时必须提供 --note 或 --evidence 说明验证结果/阻塞/跳过原因")

    with DirectoryLock(lock_dir):
        text = doc_path.read_bytes().decode("utf-8")
        newline = "\r\n" if "\r\n" in text else "\n"
        lines = text.splitlines(keepends=True)
        row_idx, parts = find_task_row(lines, task_id)

        # 修改看板行（仅状态、负责人、时间、证据列）
        parts[2] = f" {status} "
        parts[7] = f" {agent.strip() or parts[7].strip() or '-'} "
        parts[8] = f" {now_text()} "
        summary = (evidence.strip() or note.strip() or parts[9].strip())
        summary = summary.replace("|", "/").replace("\r", " ").replace("\n", " ").strip()
        if len(summary) > 100:
            summary = summary[:100] + "…"
        parts[9] = f" {summary} "
        lines[row_idx] = "|".join(parts) + ("\r\n" if newline == "\r\n" else "\n")

        # 在任务专属 HANDOFF 锚点内追加历史日志（保留所有历史记录）
        start_anchor = f"<!-- HANDOFF:{task_id} -->"
        end_anchor = f"<!-- /HANDOFF:{task_id} -->"
        start_count = sum(1 for l in lines if start_anchor in l)
        end_count = sum(1 for l in lines if end_anchor in l)
        if start_count != 1 or end_count != 1:
            raise ValueError(f"任务 {task_id} 的 HANDOFF 锚点数量异常（start={start_count}, end={end_count}），未写盘")
        s_idx = next(i for i, l in enumerate(lines) if start_anchor in l)
        e_idx = next(i for i, l in enumerate(lines) if end_anchor in l and i > s_idx)
        log_note = (note.strip() or "无补充说明").replace("\r", " ").replace("\n", "；")
        log_ev = f" 证据：{evidence.strip()}" if evidence.strip() else ""
        entry = f"- [{now_text()}] [{status}] [{agent.strip() or 'main-window'}] {log_note}{log_ev}\n"
        lines.insert(e_idx, entry if newline == "\n" else entry.rstrip("\n") + "\r\n")

        write_lines_atomic(doc_path, lines)

    # 写后自校验
    check_lines = doc_path.read_text(encoding="utf-8").splitlines(keepends=True)
    _, after_parts = find_task_row(check_lines, task_id)
    if after_parts[2].strip() != status:
        raise RuntimeError(f"写后校验失败：期望状态 {status}，实际 {after_parts[2].strip()}")


def refresh_ready(doc_path: Path, lock_dir: Path, agent_label: str) -> list[str]:
    changed: list[str] = []
    with DirectoryLock(lock_dir):
        text = doc_path.read_bytes().decode("utf-8")
        newline = "\r\n" if "\r\n" in text else "\n"
        lines = text.splitlines(keepends=True)
        tasks = load_tasks(lines)
        for idx, line in enumerate(lines):
            if not line.startswith(ROW_PREFIX):
                continue
            parts = parse_row_parts(line)
            if parts[2].strip() != "TODO":
                continue
            tid = parts[1].strip()
            deps = deps_of(tasks[tid])
            if all(tasks.get(d, {}).get("status") in ("DONE", "SKIPPED") for d in deps):
                parts[2] = " READY "
                parts[7] = f" {agent_label} "
                parts[8] = f" {now_text()} "
                ending = newline
                lines[idx] = "|".join(parts) + ending
                changed.append(tid)
        if changed:
            write_lines_atomic(doc_path, lines)
    return changed


def print_summary(doc_path: Path) -> None:
    lines = doc_path.read_text(encoding="utf-8").splitlines()
    tasks = load_tasks(lines)
    counts = Counter(t["status"] for t in tasks.values())
    print(f"文档：{doc_path}")
    print("状态统计：" + "，".join(f"{s}={counts.get(s, 0)}" for s in sorted(ALLOWED_STATUSES)))
    print("\n未完成/进行中的任务清单（按任务 ID 排序）：")
    for tid in sorted(tasks):
        t = tasks[tid]
        if t["status"] not in ("DONE", "SKIPPED"):
            deps = deps_of(t)
            unmet = [d for d in deps if tasks.get(d, {}).get("status") not in ("DONE", "SKIPPED")]
            unmet_text = f"（未满足依赖：{', '.join(unmet)}）" if unmet else ""
            print(f"  {tid:<8} {t['status']:<10} {t['wave']:<6} {t['title']} | 负责人={t['agent']} | 依赖={t['deps']}{unmet_text}")


def self_test() -> None:
    from concurrent.futures import ThreadPoolExecutor

    rows = [
        "| 任务ID | 状态 | 波次 | 原工单 | 功能小任务 | 前置依赖 | 负责人 | 更新时间 | 证据/备注 |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    tids = [f"BW-T{i:02d}" for i in range(12)]
    for i, tid in enumerate(tids):
        deps = "无" if i == 0 else f"BW-T{i-1:02d}"
        rows.append(f"| {tid} | TODO | W0 | WB0-1 | 测试任务{i} | {deps} | - | - | - |")
    body = [
        "# 测试文档\n\n",
        "## 3. 进度看板\n\n",
        "\n".join(rows) + "\n\n",
        "## 4. 任务卡\n\n",
    ]
    for tid in tids:
        body.append(f"### {tid} 测试任务\n\n<!-- HANDOFF:{tid} -->\n<!-- /HANDOFF:{tid} -->\n\n")

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        doc = tmp_path / "doc.md"
        doc.write_text("".join(body), encoding="utf-8")
        lock = tmp_path / ".locks" / "test.lockdir"

        # 1. 非法状态必须报错且不写盘
        before = doc.read_bytes()
        try:
            update_task(doc, lock, tids[0], "FINISHED", "a1", "x", "")
            raise AssertionError("非法状态未拦截")
        except ValueError:
            pass
        assert doc.read_bytes() == before

        # 2. 不存在的任务与缺锚点必须报错且不写盘
        try:
            update_task(doc, lock, "BW-NOPE", "DOING", "a1", "x", "")
            raise AssertionError("不存在任务未拦截")
        except ValueError:
            pass
        assert doc.read_bytes() == before

        # 3. 12 个线程并发标记各自不同任务 DOING，验证目录锁与原子替换无覆盖丢失
        def worker(i: int) -> None:
            update_task(doc, lock, tids[i], "DOING", f"agent-{i}", f"开始任务{i}", "")

        with ThreadPoolExecutor(max_workers=8) as pool:
            list(pool.map(worker, range(len(tids))))

        lines = doc.read_text(encoding="utf-8").splitlines(keepends=True)
        tasks = load_tasks(lines)
        for i, tid in enumerate(tids):
            assert tasks[tid]["status"] == "DOING", f"{tid} 状态被并发覆盖: {tasks[tid]['status']}"
            assert tasks[tid]["agent"] == f"agent-{i}"
            s_a, e_a = f"<!-- HANDOFF:{tid} -->", f"<!-- /HANDOFF:{tid} -->"
            assert sum(1 for l in lines if s_a in l) == 1
            assert sum(1 for l in lines if e_a in l) == 1

        # 4. 追加日志不覆盖历史日志
        update_task(doc, lock, tids[0], "VERIFYING", "agent-0", "自测通过", "go test: PASS")
        update_task(doc, lock, tids[0], "DONE", "main", "复验通过", "go test: PASS")
        text = doc.read_text(encoding="utf-8")
        assert "开始任务0" in text and "自测通过" in text and "复验通过" in text
        assert "go test: PASS" in text

        # 5. refresh-ready 只推进依赖已 DONE 的任务
        update_task(doc, lock, tids[0], "TODO", "main", "重置 T00 为待办", "")
        update_task(doc, lock, tids[1], "TODO", "agent-1", "重置为待办验证依赖门禁", "")
        changed = refresh_ready(doc, lock, "main")
        assert tids[1] not in changed
        update_task(doc, lock, tids[0], "DONE", "main", "T00 完成", "evidence")
        changed = refresh_ready(doc, lock, "main")
        assert tids[1] in changed and tids[2] not in changed
        assert load_tasks(doc.read_text(encoding="utf-8").splitlines())[tids[1]]["status"] == "READY"

        # 6. 锁目录释放后无残留 owner.txt 死锁
        assert not lock.exists() or not (lock / "owner.txt").exists()

        # 7. CRLF 换行文档标记后仍保持全 CRLF，不出现混合裸 LF
        crlf_doc = tmp_path / "crlf.md"
        crlf_text = "\r\n".join(rows) + "\r\n\r\n"
        for tid in tids:
            crlf_text += f"### {tid} t\r\n\r\n<!-- HANDOFF:{tid} -->\r\n<!-- /HANDOFF:{tid} -->\r\n\r\n"
        crlf_doc.write_bytes(crlf_text.encode("utf-8"))
        update_task(crlf_doc, lock, tids[0], "DOING", "crlf-agent", "CRLF 测试", "")
        refresh_ready(crlf_doc, lock, "main")
        after_crlf = crlf_doc.read_bytes().decode("utf-8")
        assert after_crlf.count("\r\n") > 0
        assert after_crlf.replace("\r\n", "").count("\n") == 0, "CRLF 文档写入后混入裸 LF"

    print("SELF-TEST PASS: 并发标记、锚点日志追加、状态校验、依赖 READY 推进、锁释放全部通过。")


def main() -> None:
    parser = argparse.ArgumentParser(description="docs/51 AI 浏览器原子任务进度标记工具")
    parser.add_argument("--doc", type=Path, default=DEFAULT_DOC, help="目标文档路径（默认仓库内 docs/51）")
    parser.add_argument("--lock-dir", type=Path, default=DEFAULT_LOCK, help="目录锁路径")
    parser.add_argument("--self-test", action="store_true", help="在临时副本上运行并发自测，不修改真实文档")
    parser.add_argument("--summary", action="store_true", help="打印状态统计与未完成任务依赖分析")
    parser.add_argument("--refresh-ready", action="store_true", help="把依赖已全部 DONE/SKIPPED 的 TODO 任务自动改为 READY")
    parser.add_argument("--task", default="", help="任务 ID（如 BW-06）")
    parser.add_argument("--status", default="", help="新状态：TODO/READY/DOING/VERIFYING/DONE/BLOCKED/SKIPPED")
    parser.add_argument("--agent", default="", help="执行该操作的智能体/负责人名称")
    parser.add_argument("--note", default="", help="进度说明或交接备注（自动追加到任务卡 HANDOFF 日志区）")
    parser.add_argument("--evidence", default="", help="验证证据（测试命令结果摘要/提交哈希/报告路径，显示在看板证据列）")
    args = parser.parse_args()

    if args.self_test:
        self_test()
        return

    doc = args.doc.resolve()
    if not doc.exists():
        raise SystemExit(f"找不到目标文档：{doc}")
    if args.refresh_ready:
        changed = refresh_ready(doc, args.lock_dir.resolve(), args.agent or "main-window")
        print(f"已推进为 READY 的任务（{len(changed)}）：{', '.join(changed) if changed else '无'}")
    if args.task or args.status:
        if not args.task or not args.status:
            raise SystemExit("--task 与 --status 必须同时提供")
        update_task(
            doc, args.lock_dir.resolve(), args.task.strip(), args.status.strip(),
            args.agent, args.note, args.evidence,
        )
        print(f"OK：{args.task.strip()} -> {args.status.strip()}（已写入 {doc.name} 并追加交接日志）")
    if args.summary or (not args.task and not args.status and not args.refresh_ready):
        print_summary(doc)


if __name__ == "__main__":
    main()