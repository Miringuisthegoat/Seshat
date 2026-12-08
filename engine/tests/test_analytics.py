"""Phase 5a: revision analytics."""
import json
from datetime import date, datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.storage.study_store import StudyStore
from app.study.analytics import AnalyticsService
from app.study.srs import SrsService
from tests.srs_helpers import T0, attempt, day, make_deck, review

V = "vault-a"


@pytest.fixture
def store(tmp_path):
    s = StudyStore(tmp_path)
    yield s
    s.close()


def svc(store, now=T0):
    return AnalyticsService(store, SrsService(store, clock=lambda: now), clock=lambda: now)


def quiz(store, topics, vault=V):
    qs = [{"type": "short_answer", "prompt": f"q{i}", "correct": "x", "topic": t} for i, t in enumerate(topics)]
    sid, ids = store.create_session(vault, "Quiz", {}, {}, "gemini", "m", qs)
    return sid, ids


def d(s):
    return date.fromisoformat(s)


def test_streaks_current_longest_and_at_risk():
    today = d("2026-12-07")
    active = {d("2026-12-07"), d("2026-12-06"), d("2026-12-05"), d("2026-11-20"), d("2026-11-19"), d("2026-11-18"), d("2026-11-17")}
    s = AnalyticsService.streaks(active, today)
    assert (s["current"], s["longest"], s["active_today"], s["at_risk"]) == (3, 4, True, False)
    # nothing yet today: streak still counts from yesterday but is flagged at risk
    s = AnalyticsService.streaks(active - {today}, today)
    assert (s["current"], s["active_today"], s["at_risk"]) == (2, False, True)
    # a gap of a full day breaks it
    assert AnalyticsService.streaks({d("2026-12-04")}, today)["current"] == 0
    assert AnalyticsService.streaks(set(), today) == {"current": 0, "longest": 0, "active_today": False, "at_risk": False}


def test_empty_vault_overview_has_no_invented_numbers(store):
    o = svc(store).overview(V)
    assert o["streak"]["current"] == 0 and o["lifetime"] == {"reviews": 0, "quiz_answers": 0, "exams": 0, "active_days": 0}
    assert o["retention"]["rate"] is None and o["topics"] == [] and o["focus"] == [] and o["exam_trend"] == []
    assert len(o["daily"]) == 30 and all(x["total"] == 0 for x in o["daily"])
    assert all(w["accuracy"] is None for w in o["quiz_accuracy_weekly"]) and len(o["quiz_accuracy_weekly"]) == 8


def test_daily_series_counts_activity_in_local_time(store):
    _, ids = make_deck(store, V, ["a"])
    sid, qids = quiz(store, ["Paging"])
    late = datetime(2026, 12, 7, 22, 30, tzinfo=timezone.utc)  # Dec 8 01:30 in UTC+3
    review(store, V, ids[0], "good", late)
    attempt(store, V, sid, qids[0], 1.0, late)
    now = late + timedelta(hours=1)
    utc = {x["date"]: x for x in svc(store, now).overview(V, 0)["daily"]}
    eat = {x["date"]: x for x in svc(store, now).overview(V, 180)["daily"]}
    assert utc["2026-12-07"]["reviews"] == 1 and "2026-12-08" not in utc
    assert eat["2026-12-08"]["reviews"] == 1 and eat["2026-12-08"]["quiz_answers"] == 1 and eat["2026-12-08"]["total"] == 2


def test_week_over_week_windows(store):
    _, ids = make_deck(store, V, ["a"])
    for n in (0, 1, 2):
        review(store, V, ids[0], "good", T0 - day(n))      # this week: 3 active days
    review(store, V, ids[0], "good", T0 - day(8))          # previous week: 1
    o = svc(store).overview(V)
    assert o["this_week"]["reviews"] == 3 and o["this_week"]["active_days"] == 3
    assert o["previous_week"]["reviews"] == 1 and o["lifetime"]["active_days"] == 4


def test_topics_combine_signals_and_require_evidence(store):
    _, ids = make_deck(store, V, ["c1", "c2", "c3", "c4"], topic="Paging")
    sid, qids = quiz(store, ["Paging", "Paging", "Paging", "Segmentation"])
    for i, sc in enumerate([0.0, 0.0, 1.0]):                 # paging quiz accuracy 1/3
        attempt(store, V, sid, qids[i], sc, T0 - day(1))
    attempt(store, V, sid, qids[3], 0.0, T0 - day(1))        # segmentation: one attempt only -> too little evidence
    for r in ("good", "good", "good"):                        # paging card recall 1.0 (3 reviews)
        review(store, V, ids[0], r, T0 - day(2))
    topics = {t["topic"]: t for t in svc(store).overview(V)["topics"]}
    p = topics["Paging"]
    assert p["signals"] == {"quiz_accuracy": 0.333, "card_recall": 1.0}
    assert p["mastery"] == pytest.approx(0.667, abs=0.001) and p["weak"] is False
    assert "Segmentation" not in topics  # one attempt is not evidence


def test_weak_topics_sorted_first_and_become_focus(store):
    sid, qids = quiz(store, ["Easy", "Easy", "Hard", "Hard", "Hard"])
    for i, sc in enumerate([1, 1, 0, 0, 0.5]):
        attempt(store, V, sid, qids[i], sc, T0 - day(1))
    o = svc(store).overview(V)
    assert [t["topic"] for t in o["topics"]] == ["Hard", "Easy"]
    assert o["topics"][0]["weak"] and [t["topic"] for t in o["focus"]] == ["Hard"]


def test_exam_marks_feed_topics_and_trend(store):
    qs = [{"type": "short_answer", "prompt": "q", "correct": "x", "marks": 4, "topic": "Scheduling"}]
    eid, _ = store.create_exam(V, "Mock 1", {}, {}, "gemini", "m", 4, 30, qs)
    store.finish_exam(eid, {"topics": [{"topic": "Scheduling", "score": 1, "total": 4}]}, 1.0, 600)
    o = svc(store, datetime.now(timezone.utc)).overview(V)
    assert o["topics"][0]["topic"] == "Scheduling" and o["topics"][0]["signals"] == {"exam_accuracy": 0.25} and o["topics"][0]["weak"]
    assert o["exam_trend"][0]["percent"] == 0.25 and o["lifetime"]["exams"] == 1 and o["streak"]["active_today"]


def test_due_cards_alone_surface_as_focus_when_nothing_is_weak(store):
    _, ids = make_deck(store, V, ["a"], topic="Thrashing")
    review(store, V, ids[0], "good", T0 - day(3))   # overdue, but only one review: no mastery score
    o = svc(store).overview(V)
    t = o["topics"][0]
    assert t["topic"] == "Thrashing" and t["mastery"] is None and t["cards_due"] == 1
    assert [x["topic"] for x in o["focus"]] == ["Thrashing"]


def test_quiz_accuracy_trend_buckets(store):
    sid, qids = quiz(store, ["T", "T"])
    attempt(store, V, sid, qids[0], 1.0, T0 - day(1))
    attempt(store, V, sid, qids[1], 0.0, T0 - day(10))
    w = svc(store).overview(V)["quiz_accuracy_weekly"]
    assert w[-1]["accuracy"] == 1.0 and w[-1]["answers"] == 1
    assert w[-2]["accuracy"] == 0.0 and w[-2]["answers"] == 1


def test_other_vaults_data_is_excluded(store):
    _, ids = make_deck(store, "vault-b", ["x"])
    review(store, "vault-b", ids[0], "good", T0)
    assert svc(store).overview(V)["lifetime"]["reviews"] == 0


def test_notes_say_study_time_is_not_tracked(store):
    assert any("time" in n.lower() for n in svc(store).overview(V)["notes"])


def test_overview_endpoint(tmp_path, fake_keyring, vault):
    (tmp_path / "data").mkdir()
    app = create_app(tmp_path / "data")
    client, h = TestClient(app), {"Authorization": f"Bearer {app.state.token}"}
    vid = app.state.indexes.get(str(vault)).vault_id
    _, ids = make_deck(app.state.study_store, vid, ["a"])
    client.post("/srs/review", json={"vault_path": str(vault), "card_id": ids[0], "rating": "good"}, headers=h)
    r = client.get("/analytics/overview", params={"vault_path": str(vault), "tz_offset_minutes": 180, "days": 14}, headers=h)
    assert r.status_code == 200
    o = r.json()
    assert len(o["daily"]) == 14 and o["lifetime"]["reviews"] == 1 and o["streak"]["active_today"] is True
    assert client.get("/analytics/overview", params={"vault_path": str(vault), "days": 3}, headers=h).status_code == 422
