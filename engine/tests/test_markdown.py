from app.indexing.markdown import parse_markdown

SAMPLE = """---
tags: [SIT101, "#Memory"]
course: SIT 101
---
# Memory Management

Intro about [[Virtual Memory|VM]] and [[Processes#Scheduling]] with #exam and #os/memory.

## Paging
Paging divides memory.

### Page tables
Maps pages to frames. See ![[diagram.png]].

## Segmentation
Segments.
"""


def test_structure_and_metadata():
    n = parse_markdown(SAMPLE, "fallback")
    assert n.title == "Memory Management"
    assert n.frontmatter["course"] == "SIT 101"
    assert n.tags == ["SIT101", "Memory", "exam", "os/memory"]
    assert n.wikilinks == ["Virtual Memory", "Processes", "diagram.png"]
    heads = [(s.heading, s.heading_path) for s in n.sections]
    assert heads == [
        ("Memory Management", ["Memory Management"]),
        ("Paging", ["Memory Management", "Paging"]),
        ("Page tables", ["Memory Management", "Paging", "Page tables"]),
        ("Segmentation", ["Memory Management", "Segmentation"]),
    ]


def test_code_blocks_are_not_headings_or_tags():
    text = "# Real\n\n```python\n# not a heading\nx = '#notatag'\n```\n\nInline `#alsonot` and #yes.\n"
    n = parse_markdown(text)
    assert [s.heading for s in n.sections] == ["Real"]
    assert "# not a heading" in n.sections[0].text
    assert n.tags == ["yes"]


def test_tag_edge_cases():
    n = parse_markdown("Issue #123 and http://x.com/page#anchor and #real-tag and C# is fine.\n")
    assert n.tags == ["real-tag"]


def test_preamble_without_heading_and_fallback_title():
    n = parse_markdown("Just text.\nMore text.\n", "My Note")
    assert n.title == "My Note"
    assert n.sections[0].heading == "" and n.sections[0].level == 0


def test_crlf_bom_and_bad_frontmatter():
    n = parse_markdown("\ufeff---\r\n: [bad yaml\r\n---\r\n# T\r\n\r\nBody\r\n")
    assert n.frontmatter == {} and n.title == "T"
    assert "\r" not in n.sections[0].text


def test_string_tags_and_empty_sections_skipped():
    n = parse_markdown("---\ntags: a, b c\n---\n# A\n## Empty\n## Full\ntext\n")
    assert n.tags == ["a", "b", "c"]
    assert [s.heading for s in n.sections] == ["Full"]
