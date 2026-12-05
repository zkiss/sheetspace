import json
import os
import signal
import subprocess
import tempfile
import unittest
from pathlib import Path


RUNNER = Path(__file__).resolve().parents[1] / "quota-run"
FAKE_POD = """#!/usr/bin/env python3
import json
import os
import signal
import sys
from pathlib import Path

root = Path(os.environ["QUOTA_SCENARIO"])
args = sys.argv[1:]
if "sessions" in args:
    print(json.dumps([{"id": "ses_test", "directory": f"/workspace/{root.name}"}]))
    sys.exit()

runs = root / "runs"
modes = json.loads((root / "modes").read_text())
index = len(runs.read_text().splitlines()) if runs.exists() else 0
with runs.open("a") as log:
    print(json.dumps(args), file=log)

def emit(kind, **fields):
    print(json.dumps({"type": kind, "sessionID": "ses_test", **fields}), flush=True)

def cleanup(signum, frame):
    (root / "terminated").touch()
    sys.exit(1)

signal.signal(signal.SIGTERM, cleanup)
mode = modes[index]
emit("step_start")
if mode == "quota":
    emit("error", error={"type": "provider.quota"})
    signal.pause()
elif mode == "failure":
    emit("error", error={"type": "provider.transport", "message": "Network failed"})
elif mode == "interrupt":
    signal.pause()
else:
    emit("text", part={"text": "Work complete"})
    emit("step_finish")
"""

CHECKER = """#!/usr/bin/env bash
exec python3 -c '
import json
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path

root = Path(os.environ["QUOTA_SCENARIO"])
checked = root / "checked"
remaining = 100 if checked.exists() or (root / "available").exists() else 0
assert (root / "terminated").exists()
checked.touch()
reset = datetime.now(timezone.utc) + timedelta(seconds=0.5)
print(json.dumps({"five_hour": {"remaining_percent": 100},
                  "weekly": {"remaining_percent": remaining, "resetsAt": reset.isoformat()}}))
'
"""


class QuotaRunTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        pod = self.root / "agent-pod"
        pod.write_text(FAKE_POD)
        pod.chmod(0o755)
        self.checker = self.root / "checker"
        self.checker.write_text(CHECKER)
        self.env = os.environ | {
            "PATH": f"{self.root}:{os.environ['PATH']}",
            "QUOTA_SCENARIO": str(self.root),
        }

    def run_quota(self, *args, modes=("success",)):
        (self.root / "modes").write_text(json.dumps(modes))
        return subprocess.run(
            [RUNNER, "--checker", self.checker, "--buffer", "0", *args],
            cwd=self.root, env=self.env, text=True, capture_output=True, timeout=8,
        )

    def runs(self):
        log = self.root / "runs"
        return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []

    def test_new_turn_runs_only_in_pod_with_default_model(self):
        result = self.run_quota("--image", "my-image", "Do the work")

        self.assertEqual(result.returncode, 0, result.stderr)
        run, = self.runs()
        self.assertEqual(run[run.index("--image") + 1], "my-image")
        self.assertEqual(run[run.index("--model") + 1], "openai/gpt-6.1-sol#medium")
        self.assertEqual(run[-1], "Do the work")
        self.assertIn("Session: ses_test", result.stdout)
        self.assertIn("Work complete", result.stdout)

    def test_quota_stops_active_pod_before_waiting_and_resumes_same_session(self):
        result = self.run_quota("--agent", "devflow-runner", "Do the work", modes=("quota", "success"))

        self.assertEqual(result.returncode, 0, result.stderr)
        first, resumed = self.runs()
        self.assertNotIn("--model", first)
        self.assertEqual(resumed[-5:], ["--session", "ses_test", "--agent", "devflow-runner", "Continue."])
        self.assertIn("Quota exhausted", result.stdout)

    def test_manual_resume_reuses_session_model_when_no_override_is_given(self):
        result = self.run_quota("--session", "ses_test")

        self.assertEqual(result.returncode, 0, result.stderr)
        run, = self.runs()
        self.assertNotIn("--model", run)
        self.assertEqual(run[-3:], ["--session", "ses_test", "Continue."])

    def test_missing_session_is_rejected_before_running(self):
        result = self.run_quota("--session", "ses_missing")

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("not found in this workspace", result.stderr)
        self.assertEqual(self.runs(), [])

    def test_explicit_model_and_continuation_prompt_are_supported(self):
        result = self.run_quota("--session", "ses_test", "--model", "provider/chosen", "Finish checks")

        self.assertEqual(result.returncode, 0, result.stderr)
        run, = self.runs()
        self.assertEqual(run[-3:], ["--model", "provider/chosen", "Finish checks"])

    def test_nonquota_error_stops_even_if_pod_exits_successfully(self):
        result = self.run_quota("Do the work", modes=("failure",))

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Network failed", result.stderr)
        self.assertEqual(len(self.runs()), 1)

    def test_quota_disagreement_does_not_retry(self):
        (self.root / "available").touch()
        result = self.run_quota("Do the work", modes=("quota",))

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("checker reports available quota", result.stderr)
        self.assertEqual(len(self.runs()), 1)

    def test_interrupt_stops_pod_and_reports_session(self):
        (self.root / "modes").write_text(json.dumps(["interrupt"]))
        with subprocess.Popen(
            [RUNNER, "Do the work"], cwd=self.root, env=self.env, text=True,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        ) as runner:
            self.assertIn("Session: ses_test", runner.stdout.readline())
            runner.send_signal(signal.SIGINT)
            _, stderr = runner.communicate(timeout=8)

        self.assertEqual(runner.returncode, 130, stderr)
        self.assertIn("Resume with --session ses_test", stderr)
        self.assertTrue((self.root / "terminated").exists())
