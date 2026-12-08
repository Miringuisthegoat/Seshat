"""Phase 5a: spaced repetition scheduling, queue, summary. No network, no providers."""
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.storage.study_store import StudyStore
from app.study.srs import (CardState, SrsService, apply_rating, day_bounds, format_interval, local_date, preview, MIN_EASE,
                           MAX_INTERVAL, LEECH_LAPSES)
from tests.srs_helpers import T0, day, make_deck, review

V = "vault-a"


def run(ratings, start=T0, gaps=None):
    """Apply ratings; each review happens exactly when the card is due (or after the given gap in days)."""
    st, when = CardState("c"), start
    for i, r in enumerate(ratings):
        st = apply_rating(st, r, when)
        when = st.due + (timedelta(days=gaps[i]) if gaps else timedelta())
    return st


# ------------------------------------------------------------------ scheduling maths
def test_new_card_first_ratings():
    assert apply_rating(CardState("c"), "again", T0).due == T0 + timedelta(minutes=10)
    assert apply_rating(CardState("c"), "again", T0).learning
    assert apply_rating(CardState("c"), "hard", T0).due == T0 + day(1)
    assert apply_rating(CardState("c"), "good", T0).due == T0 + day(1)
    assert apply_rating(CardState("c"), "easy", T0).due == T0 + day(3)


def test_good_good_good_grows_1_3_8():
    st, when, seen = CardState("c"), T0, []
    for _ in range(3):
        st = apply_rating(st, "good", when)
        seen.append(st.interval)
        when = st.due
    assert seen == [1, 3, 8]  # 2.5 and 7.5 round half UP, not to even


def test_again_on_review_card_is_a_lapse():
    st = run(["good", "good", "good"])
    lapsed = apply_rating(st, "again", st.due)
    assert (lapsed.lapses, lapsed.reps, lapsed.learning) == (1, 0, True)
    assert lapsed.ease == pytest.approx(2.3)
    assert lapsed.interval == 2  # round(8 * 0.3)
    assert lapsed.kind == "learning"
    back = apply_rating(lapsed, "good", lapsed.due)
    assert (back.learning, back.interval, back.kind) == (False, 2, "young")


def test_again_on_new_card_is_not_a_lapse():
    st = apply_rating(CardState("c"), "again", T0)
    assert st.lapses == 0 and st.ease == 2.5


def test_ease_never_below_floor():
    st = run(["good", "good"] + ["again", "good"] * 20)
    assert st.ease == pytest.approx(MIN_EASE)


def test_hard_slows_and_easy_speeds_up():
    base = run(["good", "good"])
    hard = apply_rating(base, "hard", base.due)
    easy = apply_rating(base, "easy", base.due)
    good = apply_rating(base, "good", base.due)
    assert hard.interval < good.interval < easy.interval
    assert hard.ease < base.ease < easy.ease


def test_late_review_earns_credit_early_does_not():
    base = run(["good", "good"])  # interval 3
    on_time = apply_rating(base, "good", base.due)
    late = apply_rating(base, "good", base.due + day(7))
    early = apply_rating(base, "good", base.last_review + timedelta(hours=6))
    assert late.interval > on_time.interval
    assert early.interval == on_time.interval


def test_interval_is_capped():
    st = CardState("c", interval=300, reps=5, reviews=5, due=T0, last_review=T0 - day(300))
    out = apply_rating(st, "easy", T0 + day(300))
    assert out.interval == MAX_INTERVAL


def test_unknown_rating_rejected():
    with pytest.raises(ValueError):
        apply_rating(CardState("c"), "meh", T0)


def test_preview_labels_for_new_and_review_cards():
    p = preview(CardState("c"), T0)
    assert [p[r]["label"] for r in ("again", "hard", "good", "easy")] == ["10m", "1d", "1d", "3d"]
    st = run(["good", "good"])
    assert preview(st, st.due)["good"]["label"] == "8d"


def test_format_interval():
    assert [format_interval(x) for x in (10 / 1440, 0.5, 1, 29, 45, 400)] == ["10m", "12h", "1d", "29d", "1.5mo", "1.1y"]


def test_day_bounds_respect_timezone():
    now = datetime(2026, 12, 7, 22, 30, tzinfo=timezone.utc)  # 01:30 on Dec 8 in UTC+3
    start, end = day_bounds(now, 180)
    assert start == datetime(2026, 12, 7, 21, 0, tzinfo=timezone.utc) and end - start == timedelta(days=1)
    assert local_date(now, 180).isoformat() == "2026-12-08" and local_date(now, 0).isoformat() == "2026-12-07"


# ------------------------------------------------------------------ service over the store
@pytest.fixture
def store(tmp_path):
    s = StudyStore(tmp_path)
    yield s
    s.close()


def svc(store, now):
    return SrsService(store, clock=lambda: now)


def test_queue_orders_learning_then_overdue_then_new(store):
    _, ids = make_deck(store, V, ["new1", "new2", "learn", "old1", "old2"])
    review(store, V, ids[2], "again", T0 - timedelta(minutes=30))           # learning, due 20 min ago
    review(store, V, ids[3], "good", T0 - day(2))                            # due 1 day ago
    review(store, V, ids[4], "good", T0 - day(5))                            # due 4 days ago: more overdue
    q = svc(store, T0).queue(V)
    assert [c["front"] for c in q["cards"]] == ["learn", "old2", "old1", "new1", "new2"]
    assert q["counts"] == {"learning": 1, "review": 2, "new": 2, "new_waiting": 2, "new_introduced_today": 1, "total_due": 5}
    assert q["cards"][1]["overdue_days"] == pytest.approx(4.0, abs=0.01)
    assert set(q["cards"][0]["preview"]) == {"again", "hard", "good", "easy"}


def test_queue_excludes_cards_not_yet_due(store):
    _, ids = make_deck(store, V, ["a"])
    review(store, V, ids[0], "good", T0)  # due tomorrow
    assert svc(store, T0 + timedelta(hours=2)).queue(V)["cards"] == []
    assert len(svc(store, T0 + day(1)).queue(V)["cards"]) == 1


def test_daily_new_card_cap_counts_cards_introduced_today(store):
    _, ids = make_deck(store, V, [f"n{i}" for i in range(6)])
    review(store, V, ids[0], "good", T0 - timedelta(hours=1))  # introduced today
    review(store, V, ids[1], "good", T0 - timedelta(hours=2))
    q = svc(store, T0).queue(V, new_limit=3)
    assert q["counts"]["new_introduced_today"] == 2 and q["counts"]["new"] == 1 and q["counts"]["new_waiting"] == 4
    assert svc(store, T0).queue(V, new_limit=0)["counts"]["new"] == 0
    # introduced yesterday does not count against today
    assert svc(store, T0 + day(1)).queue(V, new_limit=3)["counts"]["new"] == 3


def test_queue_limit_and_deck_filter(store):
    d1, _ = make_deck(store, V, ["a1", "a2", "a3"], title="One")
    d2, _ = make_deck(store, V, ["b1"], title="Two")
    assert len(svc(store, T0).queue(V, limit=2)["cards"]) == 2
    assert [c["front"] for c in svc(store, T0).queue(V, deck_id=d2)["cards"]] == ["b1"]


def test_vaults_are_isolated(store):
    make_deck(store, "vault-b", ["other"])
    assert svc(store, T0).queue(V)["cards"] == []


def test_after_review_reports_new_schedule(store):
    _, ids = make_deck(store, V, ["a"])
    review(store, V, ids[0], "good", T0)
    out = svc(store, T0).after_review(V, ids[0])
    assert (out["state"], out["interval_label"], out["leech"]) == ("young", "1d", False)


def test_summary_counts_kinds_due_and_forecast(store):
    _, ids = make_deck(store, V, ["new", "learn", "young", "mature", "late"])
    review(store, V, ids[1], "again", T0 - timedelta(minutes=30))
    review(store, V, ids[2], "good", T0 - day(1))                       # due now (exactly 1 day later)
    for i, w in enumerate([-60, -37, -9]):                               # builds interval >= 21 days
        review(store, V, ids[3], "good", T0 + day(w))
    review(store, V, ids[4], "good", T0 - day(10))                       # overdue by 9 days
    s = svc(store, T0).summary(V, forecast_days=7)
    assert s["cards"] == 5 and s["kinds"]["new"] == 1 and s["kinds"]["learning"] == 1
    assert s["kinds"]["young"] + s["kinds"]["mature"] == 3
    assert s["due_now"] >= 3 and s["overdue"] >= 1
    assert len(s["forecast"]) == 7 and s["forecast"][0]["due"] >= 3
    assert s["new_available_today"] == 1


def test_retention_counts_only_cards_already_learned(store):
    _, ids = make_deck(store, V, ["a", "b"])
    review(store, V, ids[0], "good", T0 - day(20))           # learning -> young (not counted)
    review(store, V, ids[0], "good", T0 - day(19))           # review of learned card: pass
    review(store, V, ids[0], "again", T0 - day(15))          # review of learned card: fail
    review(store, V, ids[1], "again", T0 - day(2))           # new card: not counted
    r = svc(store, T0).summary(V)["retention"]
    assert r["reviews"] == 2 and r["rate"] == 0.5
    assert svc(store, T0).summary(V)["retention"]["window_days"] == 30


def test_retention_none_without_reviews(store):
    make_deck(store, V, ["a"])
    assert svc(store, T0).summary(V)["retention"]["rate"] is None


def test_leeches_listed_after_repeated_lapses(store):
    _, ids = make_deck(store, V, ["hard card", "fine"])
    t = T0 - day(30)
    review(store, V, ids[0], "good", t)
    for i in range(LEECH_LAPSES):
        t += day(1)
        review(store, V, ids[0], "again", t)
        t += timedelta(minutes=11)
        review(store, V, ids[0], "good", t)
        t += day(2)
    s = svc(store, T0)
    assert [c["front"] for c in s.leeches(V)] == ["hard card"]
    assert s.summary(V)["leeches"] == 1


def test_replay_ignores_reviews_of_deleted_cards(store):
    did, ids = make_deck(store, V, ["a"])
    review(store, V, ids[0], "good", T0)
    store.delete_deck(did, V)
    assert svc(store, T0).summary(V)["cards"] == 0


# ------------------------------------------------------------------ API
@pytest.fixture
def api(tmp_path, fake_keyring, vault):
    (tmp_path / "data").mkdir()
    app = create_app(tmp_path / "data")
    client = TestClient(app)
    mgr = app.state.indexes.get(str(vault))
    return app, client, {"Authorization": f"Bearer {app.state.token}"}, str(vault), mgr.vault_id


def test_requires_token(api):
    _, client, _, vault, _ = api
    for path in ("/srs/queue", "/srs/summary", "/srs/leeches", "/analytics/overview"):
        assert client.get(path, params={"vault_path": vault}).status_code == 401
    assert client.post("/srs/review", json={"vault_path": vault, "card_id": "x", "rating": "good"}).status_code == 401


def test_invalid_vault_and_validation(api):
    _, client, h, vault, _ = api
    assert client.get("/srs/queue", params={"vault_path": "Z:/nope-nope"}, headers=h).status_code == 400
    assert client.get("/srs/queue", params={"vault_path": vault, "tz_offset_minutes": 9999}, headers=h).status_code == 422
    assert client.get("/srs/queue", params={"vault_path": vault, "limit": 0}, headers=h).status_code == 422
    r = client.post("/srs/review", json={"vault_path": vault, "card_id": "x", "rating": "meh"}, headers=h)
    assert r.status_code == 422 and r.json()["error"]["code"] == "validation_error"


def test_review_round_trip_over_http(api):
    app, client, h, vault, vid = api
    _, ids = make_deck(app.state.study_store, vid, ["What is a page?", "What is a frame?"])
    q = client.get("/srs/queue", params={"vault_path": vault, "tz_offset_minutes": 180}, headers=h).json()
    assert q["counts"]["new"] == 2
    r = client.post("/srs/review", json={"vault_path": vault, "card_id": ids[0], "rating": "good"}, headers=h)
    assert r.status_code == 200 and r.json()["state"] == "young" and r.json()["interval_label"] == "1d"
    q2 = client.get("/srs/queue", params={"vault_path": vault}, headers=h).json()
    assert [c["card_id"] for c in q2["cards"]] == [ids[1]]  # reviewed card now waits a day
    assert q2["counts"]["new_introduced_today"] == 1
    s = client.get("/srs/summary", params={"vault_path": vault}, headers=h).json()
    assert s["reviewed_today"] == 1 and s["kinds"]["young"] == 1
    # the existing progress endpoint sees the same review
    p = client.get("/study/progress", params={"vault_path": vault}, headers=h).json()
    assert p["flashcards"]["reviews"] == 1


def test_review_unknown_card_is_404(api):
    _, client, h, vault, _ = api
    r = client.post("/srs/review", json={"vault_path": vault, "card_id": "nope", "rating": "good"}, headers=h)
    assert r.status_code == 404 and r.json()["error"]["code"] == "card_not_found"


def test_review_cannot_touch_another_vaults_card(api):
    app, client, h, vault, _ = api
    _, ids = make_deck(app.state.study_store, "some-other-vault", ["secret"])
    r = client.post("/srs/review", json={"vault_path": vault, "card_id": ids[0], "rating": "good"}, headers=h)
    assert r.status_code == 404
