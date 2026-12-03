from app.indexing.chunker import chunk_sections, estimate_tokens
from app.indexing.markdown import parse_markdown


def chunks(text, size=650, overlap=80):
    return chunk_sections(parse_markdown(text).sections, size, overlap)


def test_one_chunk_per_small_section_with_metadata():
    cs = chunks("# A\n\n## B\nbody b\n\n## C\nbody c\n")
    assert [(c.heading, c.heading_path) for c in cs] == [("B", "A > B"), ("C", "A > C")]
    assert [c.chunk_index for c in cs] == [0, 1]


def test_large_section_splits_with_overlap_and_size_limit():
    paras = [f"Paragraph {i} " + ("word " * 60) for i in range(12)]
    cs = chunks("# T\n\n" + "\n\n".join(paras), size=200, overlap=80)
    assert len(cs) > 3
    assert all(c.token_estimate <= 200 for c in cs)
    assert all(c.heading == "T" for c in cs)
    # overlap: last paragraph of a chunk reappears at the start of the next
    last = cs[0].content.split("\n\n")[-1]
    assert cs[1].content.startswith(last)


def test_no_overlap_across_headings():
    cs = chunks("# A\n\n## B\nalpha\n\n## C\nbeta\n", overlap=500)
    assert "alpha" not in cs[1].content


def test_code_block_and_table_kept_intact():
    code = "```py\nline1\n\nline2 after blank\n```"
    table = "| a | b |\n|---|---|\n| 1 | 2 |"
    cs = chunks(f"# T\n\nintro\n\n{code}\n\n{table}\n")
    assert len(cs) == 1 and code in cs[0].content and table in cs[0].content


def test_unbroken_long_text_is_split():
    cs = chunks("# T\n\n" + "x" * 5000, size=100, overlap=0)
    assert len(cs) >= 12 and all(c.token_estimate <= 100 for c in cs)


def test_empty_input_and_estimate():
    assert chunks("") == []
    assert estimate_tokens("abcd") == 1 and estimate_tokens("abcde") == 2
