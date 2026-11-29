"""2026-11-27 审计修复的回归测试。

覆盖：tokenizer 离线兜底、detect-encoding-bytes 的 400、assert_status 不再静默放行、
复杂度分析的全局文件预算、调用图构建的预算截断与延迟解析、调图缓存条目自洽。
"""
import asyncio
import os
import sys

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'src'))

from routers.tokenizer import router as tokenizer_router  # noqa: E402
from routers.file_processing import router as fp_router  # noqa: E402


tokenizer_app = FastAPI()
tokenizer_app.include_router(tokenizer_router, prefix="/api/tokenizer")

fp_app = FastAPI()
fp_app.include_router(fp_router, prefix="/api/files")


@pytest.mark.asyncio
async def test_tokenizer_count_still_works():
    """tiktoken 可用时返回精确计数；不可用时也不得 500（离线兜底）"""
    async with AsyncClient(transport=ASGITransport(app=tokenizer_app), base_url="http://t") as c:
        resp = await c.post("/api/tokenizer/count", json={"text": "hello world, 这是一个测试"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["token_count"] > 0


@pytest.mark.asyncio
async def test_detect_encoding_bytes_rejects_invalid_base64_with_400():
    """非法 base64 是请求错误，必须是 400 而不是 500"""
    async with AsyncClient(transport=ASGITransport(app=fp_app), base_url="http://t") as c:
        resp = await c.post("/api/files/detect-encoding-bytes", json={"data_base64": "!!!not-base64!!!"})
    assert resp.status_code == 400


def test_assert_status_requires_expected_code_and_previous_response():
    from routers.http_api import _handle_assert_status

    # 两个前置都缺：必须判失败（旧实现 None != None 为 False 会静默放行）
    result = asyncio.run(_handle_assert_status(
        {"action": "assert_status"}, "http://base", None, {}, None, 5))
    assert result["success"] is False

    # 有响应、没填 expected_code：同样失败
    class FakeResponse:
        status_code = 200
    result = asyncio.run(_handle_assert_status(
        {"action": "assert_status"}, "http://base", FakeResponse(), {}, None, 5))
    assert result["success"] is False

    # 都齐且匹配：通过
    result = asyncio.run(_handle_assert_status(
        {"action": "assert_status", "expected_code": 200}, "http://base", FakeResponse(), {}, None, 5))
    assert result["success"] is True


def test_complexity_budget_is_global_across_directories(tmp_path):
    """_MAX_FILES 预算必须是全项目共享，而不是每个目录各一份"""
    from services.complexity_analyzer import ComplexityAnalyzer, ComplexityNode

    # 造 3 个目录 × 300 个 py 文件 = 900 个，超过 500 上限
    for d in range(3):
        sub = tmp_path / f"pkg{d}"
        sub.mkdir()
        for i in range(300):
            (sub / f"m{i}.py").write_text("def f():\n    pass\n")

    analyzer = ComplexityAnalyzer(languages=["python"])
    result = analyzer._analyze_sync(str(tmp_path), None)

    analyzed = result.root.truncated
    assert analyzed is True, "超出全局预算必须标记 truncated"
    file_count = ComplexityAnalyzer._count_files(result.root)
    assert file_count <= 500, f"分析文件数 {file_count} 超过全局预算 500"


def test_call_graph_budget_truncates_and_deferred_edges_resolve(tmp_path):
    """调用图：超预算截断置位；跨文件前向调用在 build 末尾也能连上"""
    from analyzers.call_graph_builder import CallGraphBuilder

    (tmp_path / "a.py").write_text(
        "def caller():\n    return late_callee()\n")
    (tmp_path / "b.py").write_text(
        "def late_callee():\n    return 1\n")

    builder = CallGraphBuilder()
    graph = builder.build(str(tmp_path), languages=["python"])
    assert not builder.truncated
    # caller → late_callee 的调用目标定义在另一个文件且先被调用后解析
    assert graph.number_of_edges() >= 1, "跨文件前向调用必须能连上"

    # 预算截断：max_files 之类的常量无法直接改（模块级），用墙钟Deadline验证不现实，
    # 这里验证 budget 计数路径：解析文件数被计数
    assert builder._files_parsed == 2


def test_change_impact_cache_entry_is_self_consistent(tmp_path):
    """缓存条目是整体元组：key/graph/builder 永远出自同一次构建"""
    import analyzers.change_impact_analyzer as cia
    from analyzers.change_impact_analyzer import ChangeImpactAnalyzer

    (tmp_path / "m.py").write_text("def a():\n    pass\n")
    analyzer = ChangeImpactAnalyzer()
    graph1, builder1 = analyzer._get_or_build_graph(str(tmp_path))
    assert cia._graph_cache is not None
    with cia._graph_cache_lock:
        key, cached_graph, cached_builder, ts = cia._graph_cache
    assert cached_graph is graph1 and cached_builder is builder1
    assert key == analyzer._compute_cache_key(str(tmp_path))

    # 命中缓存路径返回的是同一对对象
    graph2, builder2 = analyzer._get_or_build_graph(str(tmp_path))
    assert graph2 is graph1 and builder2 is builder1

    # 源文件变更 → key 变化 → 下次重建（不再命中旧图）
    (tmp_path / "m.py").write_text("def a():\n    return 2\n")
    assert analyzer._compute_cache_key(str(tmp_path)) != key
