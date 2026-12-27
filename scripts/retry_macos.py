"""Retry the CI macOS reference job once after a GitHub runner shortage."""

import json
import os
import re
import subprocess
from typing import Any

JOB = "POSIX LevelDB reference (macOS)"
UNASSIGNED = "The job was not acquired by Runner of type hosted even after multiple attempts"
CAPACITY = re.compile(r"Due to capacity constraints, jobs targeting macOS (?:(?:Intel|x64|x86_64) )?runners\b", re.IGNORECASE)


def api(path: str) -> Any:
    result = subprocess.check_output(["gh", "api", f"repos/{os.environ['GITHUB_REPOSITORY']}/{path}"])
    return json.loads(result)


def retry(run_id: int) -> None:
    run_path = f"actions/runs/{run_id}"
    page = api(f"{run_path}/attempts/1/jobs?per_page=100")
    jobs = page["jobs"]
    problems = [job for job in jobs if job["conclusion"] not in ("success", "skipped")]
    if len(jobs) != page["total_count"] or len(problems) != 1:
        return
    job = problems[0]
    if not (
        job["name"] == JOB
        and job["labels"] == ["macos-15-intel"]
        and job["conclusion"] == "cancelled"
        and job["runner_id"] == 0
        and job["runner_name"] == ""
        and job["steps"] == []
    ):
        return

    check_id = int(job["check_run_url"].rsplit("/", 1)[-1])
    annotations = api(f"check-runs/{check_id}/annotations?per_page=100")
    if len(annotations) >= 100:
        return  # A further page could contain an unrelated failure.
    failures = [(a["path"], a["message"]) for a in annotations if a["annotation_level"] == "failure"]
    shortage = any(a["annotation_level"] == "notice" and a["path"] == ".github" and CAPACITY.match(a["message"]) for a in annotations)
    if failures != [(".github", UNASSIGNED)] or not shortage:
        return

    # The first completion event can be stale if a maintainer already retried.
    run = api(run_path)
    if run["run_attempt"] != 1 or run["status"] != "completed" or run["conclusion"] != "failure":
        return
    print(f"Retrying unassigned macOS job {job['id']} on ARM64.")
    subprocess.run(["gh", "api", "--method", "POST", f"repos/{os.environ['GITHUB_REPOSITORY']}/actions/jobs/{job['id']}/rerun"], check=True)


if __name__ == "__main__":
    retry(int(os.environ["RUN_ID"]))
