from pathlib import Path
from typing import Any, NamedTuple
from unittest.mock import Mock

import pytest

from scripts import retry_macos

ASSIGNMENT_ERROR = {
    "path": ".github",
    "annotation_level": "failure",
    "message": "The job was not acquired by Runner of type hosted even after multiple attempts",
}
CAPACITY_NOTICE = {
    "path": ".github",
    "annotation_level": "notice",
    "message": "Due to capacity constraints, jobs targeting macOS Intel runners may experience longer queue times.",
}


class GitHubStub(NamedTuple):
    job: dict[str, Any]
    annotations: list[dict[str, str]]
    run: dict[str, Any]
    page: dict[str, Any]
    latest: list[dict[str, int]]
    post: Mock


@pytest.fixture
def github(monkeypatch: pytest.MonkeyPatch) -> GitHubStub:
    """GitHub can report a failed runner assignment without a capacity notice."""
    job = {
        "id": 123,
        "name": "POSIX LevelDB reference (macOS)",
        "labels": ["macos-15-intel"],
        "conclusion": "cancelled",
        "runner_id": 0,
        "runner_name": "",
        "steps": [],
        "check_run_url": "https://api.github.com/repos/example/editor/check-runs/456",
    }
    annotations = [ASSIGNMENT_ERROR.copy()]
    run = {"run_attempt": 1, "status": "completed", "conclusion": "failure", "head_branch": "main"}
    page = {"total_count": 3, "jobs": [job, {"conclusion": "success"}, {"conclusion": "skipped"}]}
    latest = [{"id": 99}]
    responses = {
        "actions/runs/99/attempts/1/jobs?per_page=100": page,
        "check-runs/456/annotations?per_page=100": annotations,
        "actions/runs/99": run,
        "actions/workflows/ci.yml/runs?branch=main&per_page=1": {"workflow_runs": latest},
        "actions/workflows/ci.yml/runs?branch=v1.2.3&per_page=1": {"workflow_runs": [{"id": 99}]},
        "actions/workflows/ci.yml/runs?branch=fix%2Fa%26b&per_page=1": {"workflow_runs": [{"id": 99}]},
    }
    post = Mock()
    monkeypatch.setenv("GITHUB_REPOSITORY", "example/editor")
    monkeypatch.setattr(retry_macos, "api", responses.__getitem__)
    monkeypatch.setattr(retry_macos, "subprocess", Mock(run=post))
    return GitHubStub(job, annotations, run, page, latest, post)


def test_full_annotation_page_cannot_rule_out_another_failure(github: GitHubStub) -> None:
    github.annotations.extend([CAPACITY_NOTICE] * (100 - len(github.annotations)))
    retry_macos.retry(99)
    github.post.assert_not_called()


@pytest.mark.parametrize("notice", [None, CAPACITY_NOTICE, {**CAPACITY_NOTICE, "message": "Other notice"}], ids=["no-notice", "capacity", "unrelated"])
def test_only_the_unassigned_job_is_retried(github: GitHubStub, notice: dict[str, str] | None) -> None:
    if notice is not None:
        github.annotations.append(notice)
    retry_macos.retry(99)
    github.post.assert_called_once_with(["gh", "api", "--method", "POST", "repos/example/editor/actions/jobs/123/rerun"], check=True)


@pytest.mark.parametrize(
    "changes",
    [
        {"name": "Browser smoke tests"},
        {"labels": ["macos-15"]},
        {"conclusion": "failure"},
        {"conclusion": "timed_out"},
        {"runner_id": 37},
        {"runner_name": "hosted"},
        {"steps": [{"name": "Set up job"}]},
    ],
)
def test_other_jobs_and_started_jobs_never_retry(github: GitHubStub, changes: dict[str, object]) -> None:
    github.job.update(changes)
    retry_macos.retry(99)
    github.post.assert_not_called()


@pytest.mark.parametrize(
    "annotations",
    [
        [],
        [CAPACITY_NOTICE],
        [{**ASSIGNMENT_ERROR, "annotation_level": "notice"}],
        [{**ASSIGNMENT_ERROR, "path": "tests/example.py"}],
        [{**ASSIGNMENT_ERROR, "message": "The operation was canceled."}, CAPACITY_NOTICE],
        [ASSIGNMENT_ERROR, ASSIGNMENT_ERROR],
        [ASSIGNMENT_ERROR, {**ASSIGNMENT_ERROR, "message": "Another failure"}],
    ],
    ids=["empty", "capacity-only", "wrong-level", "wrong-path", "cancelled", "duplicate", "other-failure"],
)
def test_only_the_exact_assignment_failure_allows_a_retry(github: GitHubStub, annotations: list[dict[str, str]]) -> None:
    github.annotations[:] = annotations
    retry_macos.retry(99)
    github.post.assert_not_called()


def test_retry_does_not_hide_unrelated_failures_or_incomplete_results(github: GitHubStub) -> None:
    github.page["total_count"] += 1
    retry_macos.retry(99)
    github.page["jobs"].append({"conclusion": "failure"})
    retry_macos.retry(99)
    github.post.assert_not_called()


@pytest.mark.parametrize("changes", [{"run_attempt": 2}, {"status": "queued"}, {"conclusion": "cancelled"}, {"conclusion": "success"}, {"head_branch": None}])
def test_stale_completion_event_is_ignored(github: GitHubStub, changes: dict[str, object]) -> None:
    github.run.update(changes)
    retry_macos.retry(99)
    github.post.assert_not_called()


@pytest.mark.parametrize("latest", [[], [{"id": 100}]])
def test_missing_or_superseded_run_never_retries(github: GitHubStub, latest: list[dict[str, int]]) -> None:
    github.latest[:] = latest
    retry_macos.retry(99)
    github.post.assert_not_called()


@pytest.mark.parametrize("ref", ["v1.2.3", "fix/a&b"])
def test_unrelated_main_run_does_not_prevent_a_retry(github: GitHubStub, ref: str) -> None:
    github.latest[:] = [{"id": 100}]
    github.run["head_branch"] = ref
    retry_macos.retry(99)
    github.post.assert_called_once()


def test_late_reruns_do_not_share_a_concurrency_group_with_new_work() -> None:
    ci = (Path(__file__).resolve().parents[1] / ".github/workflows/ci.yml").read_text(encoding="utf-8")
    concurrency = ci.split("\nconcurrency:\n", 1)[1].split("\n\n", 1)[0]
    assert "github.run_attempt == '1' && format('ref-{0}', github.event.pull_request.number || github.ref) || format('rerun-{0}', github.run_id)" in concurrency
    assert "cancel-in-progress: true" in concurrency


def test_only_the_automatic_second_attempt_uses_arm_and_retry_uses_trusted_code() -> None:
    workflows = Path(__file__).resolve().parents[1] / ".github/workflows"
    ci = (workflows / "ci.yml").read_text(encoding="utf-8")
    retry = (workflows / "retry-macos.yml").read_text(encoding="utf-8")
    assert "github.run_attempt == '2' && github.triggering_actor == 'github-actions[bot]' && 'macos-15' || 'macos-15-intel'" in ci
    assert "github.event.workflow_run.run_attempt == 1" in retry
    assert "github.event.workflow_run.conclusion == 'failure'" in retry
    assert "github.event.workflow_run.path == '.github/workflows/ci.yml'" in retry
    assert "github.event.workflow_run.head_repository.full_name == github.repository" in retry
    assert "ref: ${{ github.sha }}" in retry
    assert "persist-credentials: false" in retry
    assert "actions: write" not in ci
