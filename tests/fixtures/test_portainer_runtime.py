import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError

spec = importlib.util.spec_from_file_location("runtime", Path(__file__).parents[2] / "deploy/portainer/imagens/runtime.py")
runtime = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runtime)


class RuntimeTests(unittest.TestCase):
    def test_command_success_failure_and_timeout(self):
        self.assertEqual(runtime.command(sys.executable, "-c", "print('ok')"), "ok")
        with self.assertRaises(subprocess.CalledProcessError) as error:
            runtime.command(sys.executable, "-c", "raise SystemExit(7)")
        self.assertEqual(error.exception.returncode, 7)

    def test_timeout_kills_the_whole_process_group(self):
        # O neto escreveria o marcador depois do prazo; se o grupo inteiro
        # morreu no estouro, o marcador nunca aparece.
        with tempfile.TemporaryDirectory() as directory:
            marker = Path(directory) / "neto-sobreviveu"
            grandchild = f"import time; time.sleep(1.5); open({str(marker)!r}, 'w').close()"
            parent = f"import subprocess, sys, time; subprocess.Popen([sys.executable, '-c', {grandchild!r}]); time.sleep(10)"
            with self.assertRaises(subprocess.TimeoutExpired):
                runtime.command(sys.executable, "-c", parent, timeout=0.5)
            time.sleep(2)
            self.assertFalse(marker.exists(), "o neto ficou vivo depois do prazo")

    def test_git_fetch_does_not_detach_maintenance(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "source"
            target = Path(directory) / "target.git"
            runtime.command(*runtime.GIT, "init", "--quiet", str(source))
            runtime.command(*runtime.GIT, "-C", str(source), "-c", "user.name=Test",
                            "-c", "user.email=test@example.invalid", "commit", "--quiet",
                            "--allow-empty", "-m", "test")
            revision = runtime.command(*runtime.GIT, "-C", str(source), "rev-parse", "HEAD")
            runtime.command(*runtime.GIT, "init", "--quiet", "--bare", str(target))
            traced = subprocess.run(
                [*runtime.GIT, "--git-dir", str(target), "fetch", "--quiet", "--no-tags",
                 str(source), revision],
                check=True, capture_output=True, text=True,
                env={**os.environ, "GIT_TRACE": "1"})
            self.assertNotRegex(traced.stderr, r"run_command: git (maintenance run|gc) --auto[^\n]* --detach\b")
            self.assertEqual(runtime.command(*runtime.GIT, "--git-dir", str(target),
                                             "rev-parse", "FETCH_HEAD"), revision)
            with self.assertRaises(subprocess.CalledProcessError):
                runtime.command(*runtime.GIT, "--git-dir", str(target), "fetch", "--quiet",
                                str(source), "refs/heads/does-not-exist")

    def test_invalid_names(self):
        for stack, owner in [("a;rm", "teste"), ("deskcomm", "../outro"), ("", "teste")]:
            with self.assertRaises(ValueError):
                runtime.Observer(stack, owner)

    def test_proof_checks_official_tag_and_ancestry(self):
        with tempfile.TemporaryDirectory() as directory:
            observer = runtime.Observer("deskcomm", "teste", directory)
            with patch.object(runtime, "command", return_value="a" * 40) as command:
                self.assertEqual(observer.proof("b" * 40, "1.102.0"), "a" * 40)
                calls = [c.args for c in command.call_args_list]
                self.assertTrue(any(runtime.OFFICIAL in c for c in calls))
                self.assertTrue(any("merge-base" in c and "--is-ancestor" in c for c in calls))
                self.assertTrue(any("refs/tags/v1.102.0:refs/runtime-base/v1.102.0" in c for c in calls))

    def test_bad_ancestry_cannot_be_verified(self):
        with tempfile.TemporaryDirectory() as directory:
            observer = runtime.Observer("deskcomm", "teste", directory)
            def command(*args):
                if "merge-base" in args:
                    raise subprocess.CalledProcessError(1, "git")
                return "a" * 40
            with patch.object(runtime, "command", side_effect=command):
                with self.assertRaises(subprocess.CalledProcessError):
                    observer.proof("b" * 40, "1.102.0")
                self.assertEqual(observer.proofs, {})

    def test_report_uses_internal_endpoint_and_header_without_executing_response(self):
        observer = runtime.Observer("deskcomm", "teste")
        observation = {"services": [{"base_version": "1.102.0", "revision": "b" * 40}]}
        with patch.object(observer, "collect", return_value=observation), \
                patch.object(observer, "token", return_value="segredo-falso"), \
                patch.object(runtime.urllib.request, "urlopen") as send, \
                patch.object(runtime.Path, "touch") as touch:
            send.return_value.__enter__.return_value.status = 200
            observer.report()
            request = send.call_args.args[0]
            self.assertEqual(request.full_url, "http://app:3000/api/v1/system/agent")
            self.assertEqual(request.get_header("Authorization"), "Bearer segredo-falso")
            payload = json.loads(request.data)
            self.assertFalse(payload["supports_forced_update"])
            self.assertNotIn("segredo-falso", request.data.decode())
            self.assertEqual(payload["runtime_confirmation"], observation)
            touch.assert_called_once()

    def test_failed_report_does_not_refresh_health(self):
        observer = runtime.Observer("deskcomm", "teste")
        with patch.object(observer, "collect", return_value={"services": [{"base_version": None, "revision": None}]}), \
                patch.object(observer, "token", return_value="segredo-falso"), \
                patch.object(runtime.urllib.request, "urlopen", side_effect=HTTPError("http://app", 401, "", {}, None)), \
                patch.object(runtime.Path, "touch") as touch:
            with self.assertRaises(HTTPError):
                observer.report()
            touch.assert_not_called()


if __name__ == "__main__":
    unittest.main()
