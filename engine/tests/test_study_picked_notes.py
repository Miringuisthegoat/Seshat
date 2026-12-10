"""Phase 6c: the plugin sends individually chosen notes as exact paths in `folders`. These tests pin that contract."""
from tests.test_study import Script, env, quiz_text  # noqa: F401  (env fixture and helpers)


def sent_paths(r):
    return {p["path"] for p in r.json()["sent"]["passages"]}


def test_two_chosen_notes_are_the_only_material(env, vault):
    app, c, auth, vp = env(Script(quiz_text()))
    chosen = ["Daystar/SIT 101/Memory Management.md", "Daystar/SIT 101/Virtual Memory.md"]
    r = c.post("/quiz/generate", headers=auth, json={"vault_path": vp, "folders": chosen, "num_questions": 3})
    assert r.status_code == 200, r.text
    assert sent_paths(r) <= set(chosen) and len(sent_paths(r)) == 2  # spread over both, nothing from Processes.md


def test_one_chosen_note_excludes_its_siblings(env, vault):
    app, c, auth, vp = env(Script(quiz_text()))
    r = c.post("/quiz/generate", headers=auth, json={"vault_path": vp, "folders": ["Daystar/SIT 101/Processes.md"], "num_questions": 3})
    assert r.status_code == 200, r.text
    assert sent_paths(r) == {"Daystar/SIT 101/Processes.md"}


def test_chosen_note_that_is_not_indexed_gives_the_nothing_to_study_error_without_a_model_call(env, vault):
    script = Script(quiz_text())
    app, c, auth, vp = env(script)
    r = c.post("/quiz/generate", headers=auth, json={"vault_path": vp, "folders": ["Daystar/SIT 101/Not There.md"], "num_questions": 3})
    assert r.status_code == 422 and r.json()["error"]["code"] == "nothing_to_study" and script.bodies == []


def test_path_traversal_in_a_chosen_path_is_rejected(env, vault):
    app, c, auth, vp = env(Script(quiz_text()))
    r = c.post("/quiz/generate", headers=auth, json={"vault_path": vp, "folders": ["../secret.md"]})
    assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_filter"
