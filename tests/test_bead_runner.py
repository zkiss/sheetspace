import json
import os
import shutil
import signal
import subprocess
import tempfile
import unittest
from pathlib import Path


RUNNER = Path(__file__).resolve().parents[1] / "bead-runner"
FAKE_POD = r"""#!/usr/bin/env python3
import json
import os
import signal
import subprocess
import sys
from pathlib import Path

def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()

scenario = Path(os.environ["RUNNER_SCENARIO"])
beads = json.loads((scenario / "beads.json").read_text())
mode = (scenario / "mode").read_text()
args = sys.argv[1:]
session = "ses_fixture"
if args == ["build"]:
    print("localhost/agent-pod-base:test")
    sys.exit()
if "sessions" in args:
    print(json.dumps([{"id": session, "directory": f"/workspace/{Path.cwd().name}",
                       "title": f"Sheetspace bead {beads[0]}"}]))
    sys.exit()

prompt = args[-1]
bead = beads[0] if "--session" in args else args[args.index("--title") + 1].split()[-1]
with (scenario / "prompts").open("a") as log:
    print(prompt.splitlines()[0], file=log)
print(json.dumps({"type": "step_start", "sessionID": session}), flush=True)
if mode == "unfinished":
    sys.exit()
branch = bead + "-deliverable"
if git("branch", "--show-current") == "main":
    git("switch", "-c", branch)
if mode == "quota" and "--session" not in args and bead == beads[0]:
    print(json.dumps({"type": "error", "sessionID": session,
                      "error": {"type": "provider.quota", "message": "usage limit"}}), flush=True)
    sys.exit(1)
if mode == "interrupt":
    signal.pause()
if mode == "failure":
    print(json.dumps({"type": "error", "sessionID": session,
                      "error": {"type": "provider.invalid", "message": "unexpected failure"}}), flush=True)
    sys.exit(1)
records = Path(".beads/issues.jsonl")
issues = [json.loads(line) for line in records.read_text().splitlines()]
for issue in issues:
    if issue["id"] == bead:
        issue["status"] = "closed"
        issue["closed_at"] = issue["created_at"]
records.write_text("".join(json.dumps(issue) + "\n" for issue in issues))
Path("work.txt").write_text(bead + "\n")
git("add", str(records), "work.txt")
git("commit", "-m", f"Complete {bead}")
git("push", "origin", branch)
git("switch", "main")
if mode == "conflict" and bead == beads[0]:
    Path("work.txt").write_text("main edit\n")
    git("add", "work.txt")
    git("commit", "-m", "Concurrent edit on main")
    git("push", "origin", "main")
    merge = subprocess.run(["git", "merge", "--squash", branch])
    assert merge.returncode == 1 and git("diff", "--name-only", "--diff-filter=U") == "work.txt"
    Path("work.txt").write_text("main edit\n" + bead + "\n")
    git("add", "work.txt")
else:
    git("merge", "--squash", branch)
git("commit", "-m", f"{bead}: Deliver bead")
git("push", "origin", "main")
if mode == "after-push":
    sys.exit(1)
"""

QUOTA_CHECKER = r"""#!/usr/bin/env bash
exec python3 -c '
import json
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path

checked = Path(os.environ["RUNNER_SCENARIO"]) / "checked"
remaining = 100 if checked.exists() else 0
checked.touch()
reset = datetime.now(timezone.utc) - timedelta(seconds=28)
print(json.dumps({"five_hour": {"remaining_percent": remaining, "resetsAt": reset.isoformat()},
                  "weekly": {"remaining_percent": 100}}))
'
"""


@unittest.skipUnless(shutil.which("br") and shutil.which("git"), "requires br and git")
class BeadRunnerTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.repo = self.root / "repo"
        self.repo.mkdir()
        self.env = os.environ | {
            "PATH": f"{self.root}:{os.environ['PATH']}",
            "RUNNER_SCENARIO": str(self.root),
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_CONFIG_NOSYSTEM": "1",
        }
        self.fixture("agent-pod", FAKE_POD).chmod(0o755)
        self.fixture("podman", '#!/bin/sh\ncase "$3" in inspect) echo test-base;; exists) exit 0;; *) exit 2;; esac\n').chmod(0o755)
        self.checker = self.fixture("checker", QUOTA_CHECKER)
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.name", "Runner Test")
        self.git("config", "user.email", "runner@example.invalid")
        self.git("init", "-q", "--bare", str(self.root / "remote"))
        self.git("remote", "add", "origin", str(self.root / "remote"))
        self.command("br", "init", "--prefix", "sheetspace")
        self.first = json.loads(self.command("br", "create", "First bead", "--json"))["id"]
        (self.repo / "work.txt").write_text("original\n")
        self.fixture("mode", "success")

    def fixture(self, name, contents):
        path = self.root / name
        path.write_text(contents)
        return path

    def command(self, *args):
        return subprocess.check_output(args, cwd=self.repo, env=self.env, text=True, timeout=10)

    def git(self, *args):
        return self.command("git", *args).strip()

    def publish_backlog(self, *beads):
        self.fixture("beads.json", json.dumps([self.first, *beads]))
        self.command("br", "sync", "--flush-only")
        self.git("add", ".beads", "work.txt")
        self.git("commit", "-m", "Add backlog")
        self.git("push", "-u", "origin", "main")

    def run_runner(self, *args, succeeds=True):
        result = subprocess.run(
            [RUNNER, "--checker", self.checker, *args], cwd=self.repo, env=self.env,
            capture_output=True, text=True, timeout=20,
        )
        self.assertEqual(result.returncode == 0, succeeds, result.stdout + result.stderr)
        return result

    def prompts(self):
        return (self.root / "prompts").read_text().splitlines()

    def test_quota_resumes_same_session_before_unblocking_next_bead(self):
        second = json.loads(self.command("br", "create", "Dependent", "--deps",
                                         f"blocks:{self.first}", "--json"))["id"]
        self.publish_backlog(second)
        self.fixture("mode", "quota")

        result = self.run_runner()

        self.assertEqual(self.prompts(), [f"Complete the assigned bead: {self.first}.", "Continue.",
                                          f"Complete the assigned bead: {second}."])
        self.assertIn("No ready beads.", result.stdout)

    def test_interrupt_can_resume_using_only_session_id(self):
        self.publish_backlog()
        self.fixture("mode", "interrupt")

        with subprocess.Popen(
            [RUNNER], cwd=self.repo, env=self.env, text=True,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        ) as runner:
            self.assertIn(self.first, runner.stdout.readline())
            self.assertIn("Session: ses_fixture", runner.stdout.readline())
            runner.send_signal(signal.SIGINT)
            _, stderr = runner.communicate(timeout=10)
        self.fixture("mode", "success")
        self.run_runner("--session", "ses_fixture")

        self.assertNotEqual(runner.returncode, 0, stderr)
        self.assertEqual(self.prompts(), [f"Complete the assigned bead: {self.first}.", "Continue."])

    def test_failed_run_can_resume_from_branch_without_session_id(self):
        self.publish_backlog()
        self.fixture("mode", "failure")

        self.run_runner(succeeds=False)
        self.fixture("mode", "success")
        self.run_runner()

        self.assertEqual(self.prompts()[-1], f"Continue the current bead: {self.first}.")

    def test_claimed_bead_is_recovered_from_local_database_on_main(self):
        self.publish_backlog()
        self.command("br", "update", self.first, "--claim", "--no-auto-flush")

        self.run_runner()

        self.assertEqual(self.prompts(), [f"Continue the current bead: {self.first}."])

    def test_workspace_recovery_uses_ledger_when_beads_file_has_squash_conflicts(self):
        self.publish_backlog()
        branch = f"{self.first}-deliverable"
        records = self.repo / ".beads/issues.jsonl"
        original = records.read_text()
        self.git("switch", "-c", branch)
        records.write_text(original.replace("First bead", "Deliverable title"))
        self.git("commit", "-am", "Deliverable edit")
        self.git("switch", "main")
        records.write_text(original.replace("First bead", "Main title"))
        self.git("commit", "-am", "Concurrent title edit")
        with self.assertRaises(subprocess.CalledProcessError):
            self.git("merge", "--squash", branch)
        ledger = self.repo / ".ratchet/events.jsonl"
        ledger.parent.mkdir()
        ledger.write_text(json.dumps({"type": "task.add", "taskId": "deliverable-1",
                                      "summary": f"{self.first}: Deliverable"}) + "\n")
        self.fixture("mode", "unfinished")

        self.run_runner(succeeds=False)

        self.assertEqual(self.prompts(), [f"Continue the current bead: {self.first}."])
        self.assertIn("<<<<<<<", records.read_text())

    def test_successful_session_without_publication_does_not_start_next_bead(self):
        second = json.loads(self.command("br", "create", "Independent", "--json"))["id"]
        self.publish_backlog(second)
        self.fixture("mode", "unfinished")

        result = self.run_runner(succeeds=False)

        self.assertIn("before confirming publication", result.stderr)
        self.assertEqual(len(self.prompts()), 1)

    def test_agent_can_resolve_squash_conflict_before_publication(self):
        self.publish_backlog()
        self.fixture("mode", "conflict")

        self.run_runner()

        self.assertEqual(self.git("show", "origin/main:work.txt"), f"main edit\n{self.first}")

    def test_resume_checks_already_published_bead_before_calling_agent(self):
        self.publish_backlog()
        self.fixture("mode", "after-push")

        self.run_runner(succeeds=False)
        self.run_runner("--session", "ses_fixture")

        self.assertEqual(len(self.prompts()), 1)
