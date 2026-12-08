"""Phase 5b: study planner (storage, priorities, weekly schedule, report, API)."""
from datetime import date, datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.storage.planner_store import PlannerStore
from app.storage.study_store import StudyStore
from app.study.analytics import AnalyticsService
from app.study.planner import PlannerService, allocate, exam_urgency, monday_of
from app.study.srs import SrsService
from tests.srs_helpers import T0, attempt, day, make_deck, review

V = "vault-a"
MON = date(2026, 12, 7)  # T0 is Monday 2026-12-07 09:00 UTC


@pytest.fixture
def env(tmp_path):
    ss, ps = StudyStore(tmp_path), PlannerStore(tmp_path)
    srs = SrsService(ss, clock=lambda: T0)
    svc = PlannerService(ps, srs, AnalyticsService(ss, srs, clock=lambda: T0), clock=lambda: T0)
    yield svc, ps, ss
    ps.close()
    ss.close()


def week(minutes=60):
    return {d: minutes for d in ("mon", "tue", "wed", "thu", "fri", "sat", "sun")}


# ---------------------------------------------------------------- pure functions
def test_monday_and_urgency():
    assert monday_of(date(2026, 12, 10)) == MON and monday_of(MON) == MON
    assert exam_urgency(-1) == 0 and exam_urgency(0) == 3 and exam_urgency(7) == 1.5
    assert exam_urgency(1) > exam_urgency(7) > exam_urgency(30)


def test_allocate_puts_best_topic_first_and_never_twice_a_day():
    days = [(MON, 60), (MON + day(1), 60)]
    placed, left = allocate([{"id": "a", "remaining": 90}, {"id": "b", "remaining": 30}], days, 45)
    assert left == {}
    assert placed[0] == ("a", MON, 45)
    assert len({(t, d) for t, d, _ in placed}) == len(placed)  # no topic twice on one day
    assert sum(m for _, d, m in placed if d == MON) <= 60


def test_allocate_reports_what_does_not_fit_and_skips_tiny_gaps():
    placed, left = allocate([{"id": "a", "remaining": 120}], [(MON, 50), (MON + day(1), 10)], 45)
    assert placed == [("a", MON, 45)] and left == {"a": 75}  # the 10-minute gap is below the 15-minute minimum chunk
    placed, left = allocate([{"id": "a", "remaining": 120}], [], 45)
    assert placed == [] and left == {"a": 120}


def test_allocate_short_final_chunk_is_allowed():
    placed, left = allocate([{"id": "a", "remaining": 10}], [(MON, 60)], 45)
    assert placed == [("a", MON, 10)] and left == {}


# --------------------------------------------------------------------- storage
def test_topic_crud_duplicates_and_isolation(env):
    _, ps, _ = env
    t = ps.add_topic(V, "Paging", course="SIT 101", priority=3)
    assert t["status"] == "todo" and t["flagged"] is False
    assert ps.add_topic(V, "paging", course="SIT 101") is None          # same title, same course, case-insensitive
    assert ps.add_topic(V, "Paging", course="SIT 202") is not None      # different course is fine
    assert ps.add_topic("other", "Paging", course="SIT 101") is not None
    assert [x["title"] for x in ps.list_topics(V, course="sit 101")] == ["Paging"]
    assert ps.get_topic(t["id"], "other") is None
    assert ps.update_topic(t["id"], V, est_minutes=90, flagged=True)["est_minutes"] == 90
    assert ps.update_topic(t["id"], "other", est_minutes=5) is None
    other = ps.add_topic(V, "Segmentation", course="SIT 101")
    assert ps.update_topic(other["id"], V, title="paging") == "duplicate"
    with pytest.raises(ValueError):
        ps.update_topic(t["id"], V, status="done")  # status changes go through set_topic_status


def test_status_and_completed_at(env):
    _, ps, _ = env
    t = ps.add_topic(V, "A")
    d = ps.set_topic_status(t["id"], V, "done")
    assert d["status"] == "done" and d["completed_at"]
    assert ps.set_topic_status(t["id"], V, "todo")["completed_at"] is None


def test_deleting_topic_removes_its_sessions(env):
    _, ps, _ = env
    t = ps.add_topic(V, "A")
    ps.add_session(V, t["id"], "study", "2026-12-08", 30)
    assert ps.delete_topic(t["id"], V) and ps.list_sessions(V, "2026-12-01", "2026-12-31") == []
    assert not ps.delete_topic(t["id"], V)


def test_clear_generated_keeps_done_skipped_and_manual(env):
    _, ps, _ = env
    t = ps.add_topic(V, "A")
    g1 = ps.add_session(V, t["id"], "study", "2026-12-08", 30, generated=True)
    g2 = ps.add_session(V, t["id"], "study", "2026-12-09", 30, generated=True)
    g3 = ps.add_session(V, t["id"], "study", "2026-12-10", 30, generated=True)
    manual = ps.add_session(V, t["id"], "study", "2026-12-11", 30)
    ps.update_session(g2["id"], V, "done", 40)
    ps.update_session(g3["id"], V, "skipped", None)
    assert ps.clear_generated(V, "2026-12-07", "2026-12-13") == 1
    left = {s["id"] for s in ps.list_sessions(V, "2026-12-07", "2026-12-13")}
    assert left == {g2["id"], g3["id"], manual["id"]} and g1["id"] not in left


def test_session_done_minutes_and_move(env):
    _, ps, _ = env
    t = ps.add_topic(V, "A")
    s = ps.add_session(V, t["id"], "study", "2026-12-08", 30, generated=True)
    assert ps.update_session(s["id"], V, "done", 50)["actual_minutes"] == 50
    s2 = ps.add_session(V, t["id"], "study", "2026-12-09", 25)
    ps.update_session(s2["id"], V, "done", None)
    assert ps.done_minutes_by_topic(V) == {t["id"]: 75}                 # actual if given, planned otherwise
    mv = ps.move_session(s["id"], V, "2026-12-12")
    assert mv["day"] == "2026-12-12" and mv["generated"] == 0           # moved sessions become yours


def test_session_check_constraints(env):
    _, ps, _ = env
    with pytest.raises(Exception):
        ps.add_session(V, None, "study", "2026-12-08", 2)


# ------------------------------------------------------------------ priorities
def test_priorities_rank_and_explain(env):
    svc, ps, ss = env
    hi = ps.add_topic(V, "Deadlocks", priority=3, difficulty=5, flagged=True)
    lo = ps.add_topic(V, "History", priority=1, difficulty=1)
    done = ps.add_topic(V, "Finished")
    ps.set_topic_status(done["id"], V, "done")
    out = svc.priorities(V)
    assert [t["title"] for t in out["topics"]] == ["Deadlocks", "History"] and out["total"] == 2
    r = out["topics"][0]
    assert "you flagged it as difficult" in r["reasons"] and "no results yet for this topic" in r["reasons"]
    assert r["score"] == pytest.approx(3 + 1 + 0.5 + 1)


def test_weak_results_raise_priority(env):
    svc, ps, ss = env
    a = ps.add_topic(V, "Paging")
    b = ps.add_topic(V, "Scheduling")
    sid, qids = ss.create_session(V, "Q", {}, {}, "gemini", "m",
                                  [{"type": "short_answer", "prompt": f"q{i}", "correct": "x", "topic": t} for i, t in enumerate(["Paging"] * 3 + ["Scheduling"] * 3)])
    for i in range(3):
        attempt(ss, V, sid, qids[i], 0.0, T0 - day(1))        # Paging: 0%
        attempt(ss, V, sid, qids[3 + i], 1.0, T0 - day(1))    # Scheduling: 100%
    out = svc.priorities(V)["topics"]
    assert [t["title"] for t in out] == ["Paging", "Scheduling"]
    assert "mastery 0% from your results" in out[0]["reasons"]
    assert out[0]["components"]["weakness"] == 2.0 and out[1]["components"]["weakness"] == 0.0


def test_exam_urgency_applies_by_course_and_ignores_past_exams(env):
    svc, ps, _ = env
    os_ = ps.add_topic(V, "Paging", course="SIT 101")
    db = ps.add_topic(V, "Joins", course="SIT 202")
    ps.add_exam(V, "SIT 101 CAT", "SIT 101", "2026-12-10")
    ps.add_exam(V, "Old exam", "SIT 202", "2026-11-01")
    out = {t["title"]: t for t in svc.priorities(V)["topics"]}
    assert out["Paging"]["components"]["exam"] == exam_urgency(3)
    assert "SIT 101 CAT in 3 days" in out["Paging"]["reasons"]
    assert "exam" not in out["Joins"]["components"]
    assert svc.priorities(V)["topics"][0]["title"] == "Paging"


def test_remaining_minutes_subtract_logged_work(env):
    svc, ps, _ = env
    t = ps.add_topic(V, "A", est_minutes=90)
    s = ps.add_session(V, t["id"], "study", "2026-12-07", 30)
    ps.update_session(s["id"], V, "done", 40)
    r = svc.priorities(V)["topics"][0]
    assert (r["done"], r["remaining"]) == (40, 50)


# -------------------------------------------------------------------- schedule
def test_generate_week_respects_capacity_and_priority(env):
    svc, ps, _ = env
    a = ps.add_topic(V, "Important", priority=3, est_minutes=90)
    b = ps.add_topic(V, "Minor", priority=1, est_minutes=45)
    out = svc.generate_week(V, MON, 0, week(60), 45)
    sessions = out["created"]
    assert out["unscheduled"] == [] and out["warnings"] == []
    per_day: dict = {}
    for s in sessions:
        per_day[s["day"]] = per_day.get(s["day"], 0) + s["minutes"]
    assert all(m <= 60 for m in per_day.values())
    assert sum(s["minutes"] for s in sessions if s["topic_id"] == a["id"]) == 90
    assert sessions[0]["topic_id"] == a["id"] and sessions[0]["day"] == "2026-12-07"   # best topic first, earliest day
    assert all(s["generated"] == 1 for s in sessions)


def test_generate_week_skips_past_days(env):
    svc, ps, _ = env
    ps.add_topic(V, "A", est_minutes=30)
    out = svc.generate_week(V, MON - day(7), 0, week(60))          # last week: all in the past
    assert out["created"] == [] and "past" in out["warnings"][0]
    late = datetime(2026, 12, 9, 9, 0, tzinfo=timezone.utc)
    svc.clock = lambda: late                                         # Wednesday: Mon and Tue are gone
    out = svc.generate_week(V, MON, 0, week(60))
    assert min(s["day"] for s in out["created"]) == "2026-12-09"


def test_generate_week_uses_local_today(env):
    svc, ps, _ = env
    ps.add_topic(V, "A", est_minutes=30)
    svc.clock = lambda: datetime(2026, 12, 7, 22, 30, tzinfo=timezone.utc)   # already Tuesday in UTC+3
    out = svc.generate_week(V, MON, 180, week(60))
    assert min(s["day"] for s in out["created"]) == "2026-12-08"


def test_zero_minute_days_are_left_empty(env):
    svc, ps, _ = env
    ps.add_topic(V, "A", est_minutes=200)
    m = week(60)
    m["tue"] = 0
    days = {s["day"] for s in svc.generate_week(V, MON, 0, m)["created"]}
    assert "2026-12-08" not in days


def test_overflow_is_reported_not_hidden(env):
    svc, ps, _ = env
    ps.add_topic(V, "Big", est_minutes=1000)
    out = svc.generate_week(V, MON, 0, week(30))
    placed = sum(s["minutes"] for s in out["created"])
    assert placed == 210 and out["unscheduled"] == [{"topic_id": out["unscheduled"][0]["topic_id"], "title": "Big", "minutes": 790}]
    assert out["warnings"]


def test_no_topics_warns(env):
    svc, _, _ = env
    out = svc.generate_week(V, MON, 0, week(60))
    assert out["created"] == [] and any("Add topics" in w for w in out["warnings"])


def test_regenerate_is_idempotent_and_keeps_done_work(env):
    svc, ps, _ = env
    t = ps.add_topic(V, "A", est_minutes=90)
    first = svc.generate_week(V, MON, 0, week(60), 45)
    done = first["created"][0]
    ps.update_session(done["id"], V, "done", 45)
    second = svc.generate_week(V, MON, 0, week(60), 45)
    allsess = ps.list_sessions(V, "2026-12-07", "2026-12-13")
    assert [s["id"] for s in allsess if s["status"] == "done"] == [done["id"]]
    # 90 est - 45 done leaves exactly one more 45-minute chunk; nothing duplicated
    assert sum(s["minutes"] for s in allsess if s["status"] == "planned") == 45
    assert sum(1 for s in allsess if s["kind"] == "study") == 2 and second["cleared"] == 1


def test_hand_made_sessions_count_against_capacity_and_remaining(env):
    svc, ps, _ = env
    t = ps.add_topic(V, "A", est_minutes=60)
    ps.add_session(V, t["id"], "study", "2026-12-07", 30)                 # yours: stays, and counts as planned work
    out = svc.generate_week(V, MON, 0, week(60), 45)
    assert sum(s["minutes"] for s in out["created"] if s["kind"] == "study") == 30
    mon = [s for s in out["created"] if s["day"] == "2026-12-07"]
    assert all(s["minutes"] <= 30 for s in mon)                           # 60 - 30 already booked


def test_review_block_reserved_when_cards_are_due(env):
    svc, ps, ss = env
    _, ids = make_deck(ss, V, [f"c{i}" for i in range(20)])
    for cid in ids:
        review(ss, V, cid, "good", T0 - day(2))                           # all 20 due now
    ps.add_topic(V, "A", est_minutes=200)
    out = svc.generate_week(V, MON, 0, week(60), 45)
    rev = [s for s in out["created"] if s["kind"] == "review"]
    assert rev and rev[0]["day"] == "2026-12-07" and rev[0]["minutes"] == 10 and rev[0]["topic_id"] is None   # 20 cards x 30s
    mon_total = sum(s["minutes"] for s in out["created"] if s["day"] == "2026-12-07")
    assert mon_total <= 60
    assert out["created"][0]["kind"] == "review"                          # review comes first within the day


def test_no_review_block_without_due_cards(env):
    svc, ps, _ = env
    ps.add_topic(V, "A", est_minutes=60)
    assert all(s["kind"] == "study" for s in svc.generate_week(V, MON, 0, week(60))["created"])


# ----------------------------------------------------------------------- report
def test_report_numbers(env):
    svc, ps, ss = env
    a = ps.add_topic(V, "Paging", est_minutes=60)
    b = ps.add_topic(V, "Segmentation", est_minutes=60)
    s1 = ps.add_session(V, a["id"], "study", "2026-12-07", 45)
    s2 = ps.add_session(V, a["id"], "study", "2026-12-07", 30)
    s3 = ps.add_session(V, b["id"], "study", "2026-12-06", 45)           # previous week: excluded
    s4 = ps.add_session(V, b["id"], "study", "2026-12-08", 45)
    ps.update_session(s1["id"], V, "done", 50)
    ps.update_session(s2["id"], V, "skipped", None)
    svc.clock = lambda: datetime(2026, 12, 9, 9, 0, tzinfo=timezone.utc)  # Wednesday: s4 (Tue) is missed
    r = svc.report(V, MON)
    assert r["sessions"] == {"planned": 2, "done": 1, "skipped": 1, "missed": 1}
    assert r["minutes"] == {"planned": 90, "done": 50, "completion": 0.556}
    assert [m["id"] for m in r["missed_sessions"]] == [s4["id"]]
    assert {t["title"]: (t["planned"], t["done"]) for t in r["topics_worked"]} == {"Paging": (45, 50), "Segmentation": (45, 0)}
    assert any("cannot see" in n for n in r["notes"])


def test_report_empty_week_has_no_invented_completion(env):
    svc, _, _ = env
    r = svc.report(V, MON)
    assert r["minutes"] == {"planned": 0, "done": 0, "completion": None} and r["topics_completed"] == [] and r["next_focus"] == []


def test_report_lists_topics_completed_this_week(env):
    svc, ps, _ = env
    t = ps.add_topic(V, "Paging")
    ps.set_topic_status(t["id"], V, "done")
    r = svc.report(V, monday_of(datetime.now(timezone.utc).date()))
    assert r["topics_completed"] == ["Paging"]


# -------------------------------------------------------------------------- API
@pytest.fixture
def api(tmp_path, fake_keyring, vault):
    (tmp_path / "data").mkdir()
    app = create_app(tmp_path / "data")
    client = TestClient(app)
    return app, client, {"Authorization": f"Bearer {app.state.token}"}, str(vault)


def test_requires_token(api):
    _, c, _, v = api
    for m, p in (("get", "/planner/topics"), ("get", "/planner/priorities"), ("get", "/planner/schedule"), ("get", "/planner/report"), ("get", "/planner/exams")):
        assert getattr(c, m)(p, params={"vault_path": v}).status_code == 401
    assert c.post("/planner/topics", json={"vault_path": v, "title": "x"}).status_code == 401


def test_topic_lifecycle_over_http(api):
    _, c, h, v = api
    r = c.post("/planner/topics", json={"vault_path": v, "title": "Paging", "course": "SIT 101", "priority": 3, "est_minutes": 60}, headers=h)
    assert r.status_code == 201
    tid = r.json()["id"]
    assert c.post("/planner/topics", json={"vault_path": v, "title": "PAGING", "course": "SIT 101"}, headers=h).json()["error"]["code"] == "topic_exists"
    p = c.patch(f"/planner/topics/{tid}", json={"vault_path": v, "difficulty": 5, "status": "in_progress"}, headers=h).json()
    assert (p["difficulty"], p["status"], p["title"]) == (5, "in_progress", "Paging")
    assert c.get("/planner/topics", params={"vault_path": v, "status": "in_progress"}, headers=h).json()["topics"][0]["id"] == tid
    assert c.get("/planner/topics", params={"vault_path": v, "status": "bogus"}, headers=h).status_code == 422
    assert c.delete(f"/planner/topics/{tid}", params={"vault_path": v}, headers=h).status_code == 200
    assert c.delete(f"/planner/topics/{tid}", params={"vault_path": v}, headers=h).json()["error"]["code"] == "topic_not_found"
    assert c.patch("/planner/topics/nope", json={"vault_path": v, "difficulty": 2}, headers=h).status_code == 404


def test_bulk_add_skips_duplicates(api):
    _, c, h, v = api
    c.post("/planner/topics", json={"vault_path": v, "title": "A"}, headers=h)
    r = c.post("/planner/topics/bulk", json={"vault_path": v, "topics": [{"title": "A"}, {"title": "B", "note_path": "Notes/B.md"}]}, headers=h).json()
    assert [t["title"] for t in r["created"]] == ["B"] and r["skipped_duplicates"] == ["A"]


def test_validation(api):
    _, c, h, v = api
    assert c.post("/planner/topics", json={"vault_path": v, "title": "x", "priority": 9}, headers=h).status_code == 422
    assert c.post("/planner/exams", json={"vault_path": v, "title": "x", "exam_date": "12/12/2026"}, headers=h).status_code == 422
    assert c.post("/planner/schedule/generate", json={"vault_path": v, "minutes_per_day": {"funday": 30}}, headers=h).status_code == 422
    assert c.post("/planner/schedule/generate", json={"vault_path": v, "minutes_per_day": {"mon": 9000}}, headers=h).status_code == 422
    assert c.post("/planner/schedule/generate", json={"vault_path": v, "week_start": "tomorrow"}, headers=h).status_code == 422
    assert c.get("/planner/schedule", params={"vault_path": v, "week_start": "tomorrow"}, headers=h).status_code == 422
    assert c.post("/planner/topics", json={"vault_path": "Z:/nope-nope", "title": "x"}, headers=h).status_code == 400


def test_plan_week_work_and_report_flow(api):
    _, c, h, v = api
    tid = c.post("/planner/topics", json={"vault_path": v, "title": "Paging", "est_minutes": 90}, headers=h).json()["id"]
    c.post("/planner/exams", json={"vault_path": v, "title": "CAT 1", "exam_date": "2099-01-01"}, headers=h)
    assert len(c.get("/planner/exams", params={"vault_path": v}, headers=h).json()["exams"]) == 1
    pri = c.get("/planner/priorities", params={"vault_path": v}, headers=h).json()
    assert pri["topics"][0]["title"] == "Paging"
    ws = "2099-01-05"  # far-future Monday so the whole week is schedulable whatever today is
    g = c.post("/planner/schedule/generate", json={"vault_path": v, "week_start": ws, "minutes_per_day": {d: 60 for d in ("mon", "tue", "wed")}}, headers=h)
    assert g.status_code == 200 and g.json()["warnings"] == []
    sched = c.get("/planner/schedule", params={"vault_path": v, "week_start": ws}, headers=h).json()
    assert sum(s["minutes"] for s in sched["sessions"]) == 90 and sched["minutes"]["planned"] == 90
    first = sched["sessions"][0]
    d1 = c.patch(f"/planner/sessions/{first['id']}", json={"vault_path": v, "status": "done", "actual_minutes": 45}, headers=h).json()
    assert d1["status"] == "done" and d1["topic_remaining_minutes"] == 45 and d1["suggest_complete"] is False
    assert c.get("/planner/topics", params={"vault_path": v}, headers=h).json()["topics"][0]["status"] == "in_progress"
    second = sched["sessions"][1]
    d2 = c.patch(f"/planner/sessions/{second['id']}", json={"vault_path": v, "status": "done", "actual_minutes": 45}, headers=h).json()
    assert d2["suggest_complete"] is True                                     # suggested, never automatic
    assert c.get("/planner/topics", params={"vault_path": v}, headers=h).json()["topics"][0]["status"] == "in_progress"
    c.patch(f"/planner/topics/{tid}", json={"vault_path": v, "status": "done"}, headers=h)
    rep = c.get("/planner/report", params={"vault_path": v, "week_start": ws}, headers=h).json()
    assert rep["minutes"]["done"] == 90 and rep["sessions"]["done"] == 2


def test_session_endpoints(api):
    _, c, h, v = api
    tid = c.post("/planner/topics", json={"vault_path": v, "title": "A"}, headers=h).json()["id"]
    assert c.post("/planner/sessions", json={"vault_path": v, "day": "2099-01-05", "minutes": 30}, headers=h).status_code == 422   # study needs a topic
    assert c.post("/planner/sessions", json={"vault_path": v, "topic_id": "nope", "day": "2099-01-05", "minutes": 30}, headers=h).status_code == 404
    s = c.post("/planner/sessions", json={"vault_path": v, "topic_id": tid, "day": "2099-01-05", "minutes": 30}, headers=h).json()
    mv = c.patch(f"/planner/sessions/{s['id']}", json={"vault_path": v, "day": "2099-01-07"}, headers=h).json()
    assert mv["day"] == "2099-01-07"
    assert c.patch(f"/planner/sessions/{s['id']}", json={"vault_path": v, "status": "bogus"}, headers=h).status_code == 422
    assert c.delete(f"/planner/sessions/{s['id']}", params={"vault_path": v}, headers=h).status_code == 200
    assert c.patch("/planner/sessions/nope", json={"vault_path": v, "status": "done"}, headers=h).status_code == 404


def test_other_vaults_plan_is_invisible(api, tmp_path):
    app, c, h, v = api
    store = app.state.planner_store if getattr(app.state, "planner_store", None) else None
    c.post("/planner/topics", json={"vault_path": v, "title": "Mine"}, headers=h)
    other = tmp_path / "other-vault"
    (other / ".obsidian").mkdir(parents=True)
    assert c.get("/planner/topics", params={"vault_path": str(other)}, headers=h).json()["topics"] == []
