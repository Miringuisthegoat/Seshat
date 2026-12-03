import os

import pytest

from app.indexing.scanner import discover, hash_file


def paths(root, **kw):
    return [f.path for f in discover(root, **kw)]


def test_discovers_markdown_only_and_skips_hidden(vault):
    (vault / "readme.txt").write_text("x")
    (vault / ".trash").mkdir()
    (vault / ".trash" / "old.md").write_text("old")
    got = paths(vault)
    assert "Daystar/SIT 101/Processes.md" in got
    assert all(p.endswith(".md") and ".trash" not in p and ".obsidian" not in p for p in got)


def test_exclusions_and_inclusions_case_insensitive(vault):
    assert not any(p.startswith("Daystar") for p in paths(vault, excluded_folders=["daystar"]))
    assert "Daystar/SIT 101/Processes.md" not in paths(vault, excluded_files=["DAYSTAR/sit 101/processes.md"])
    only = paths(vault, included_folders=["Daystar/SIT 101"])
    assert len(only) == 3
    assert paths(vault, included_folders=["Nowhere"]) == []
    assert paths(vault, excluded_folders=["Daystar\\SIT 101"]) == []


def test_symlinks_are_not_followed(vault, tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "secret.md").write_text("secret")
    try:
        os.symlink(outside, vault / "link", target_is_directory=True)
        os.symlink(outside / "secret.md", vault / "secret-link.md")
    except (OSError, NotImplementedError):
        pytest.skip("symlinks unavailable")
    assert not any("secret" in p or p.startswith("link") for p in paths(vault))


def test_hash_is_content_based(tmp_path):
    a, b = tmp_path / "a.md", tmp_path / "b.md"
    a.write_text("same")
    b.write_text("same")
    assert hash_file(a) == hash_file(b)
    b.write_text("different")
    assert hash_file(a) != hash_file(b)
