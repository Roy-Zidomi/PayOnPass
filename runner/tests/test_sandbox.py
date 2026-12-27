"""Tests that start containers. AGN-2 asks for proof that code in the sandbox cannot get out."""

import json

import pytest

from payonpass_runner import sandbox
from payonpass_runner.errors import EnvironmentUnavailable, InfrastructureError, SpecError
from payonpass_runner.execute import Environment
from payonpass_runner.process import Finished
from payonpass_runner.sandbox import Completed, Limits
from payonpass_runner.snapshot import FileEntry
from samples import SampleTask

LIMITS = Limits(timeout_seconds=20, cpu=1, memory_mb=256)


@pytest.fixture(scope="module")
def task() -> SampleTask:
    return SampleTask("cart-discount")


@pytest.fixture(scope="module")
def environment(task: SampleTask) -> Environment:
    return Environment(task.spec, task.base)


def _shell(environment: Environment, script: str, limits: Limits = LIMITS) -> Completed:
    return environment.run({"note.txt": FileEntry(b"hello")}, ["bash", "-c", script], limits)


@pytest.mark.docker
class TestSandbox:
    def test_AGN2_there_is_no_network(self, environment: Environment) -> None:
        script = """
        ls /sys/class/net | grep -v '^lo$' && echo "extra interface"
        for target in 1.1.1.1/443 169.254.169.254/80 172.17.0.1/2375 host.docker.internal/80; do
          timeout 3 bash -c "exec 3<>/dev/tcp/$target" 2>/dev/null && echo "reached $target"
        done
        echo checked
        """
        assert _shell(environment, script).log == "checked\n"

    def test_AGN2_there_are_no_secrets(
        self, environment: Environment, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setenv("GROQ_API_KEY", "canary-secret")
        monkeypatch.setenv("PAYONPASS_VERIFIER_KEY", "canary-secret")
        done = _shell(environment, "env; cat /proc/*/environ | tr '\\0' '\\n'; mount; ls -a / /work /tmp")
        assert "HOME=/tmp" in done.log
        for text in ("canary", "KEY", "docker.sock", "Users"):
            assert text not in done.log

    def test_AGN2_the_user_has_no_rights(self, environment: Environment) -> None:
        script = """
        id -u
        grep -E '^(CapPrm|CapEff|CapBnd|NoNewPrivs)' /proc/self/status | tr -s '\\t' ' '
        for path in /etc/x /usr/x /home/node/x /work/node_modules/x; do
          touch $path 2>/dev/null && echo "wrote $path"
        done
        [ -e /var/run/docker.sock ] && echo "docker socket"
        cat /etc/shadow 2>/dev/null
        echo checked
        """
        assert _shell(environment, script).log.splitlines() == [
            "1000",
            "CapPrm: 0000000000000000",
            "CapEff: 0000000000000000",
            "CapBnd: 0000000000000000",
            "NoNewPrivs: 1",
            "checked",
        ]

    def test_AGN2_jobs_leave_nothing_behind(self, environment: Environment) -> None:
        first = _shell(
            environment, "cat note.txt; echo secret > /work/left; echo secret > /tmp/left; ls /work"
        )
        assert "left" in first.log
        second = _shell(environment, "ls /work /tmp; cat /work/left /tmp/left")
        assert "secret" not in second.log
        assert "note.txt" in second.log

    def test_AGN3_time_limit(self, environment: Environment) -> None:
        done = _shell(environment, "trap '' TERM; while true; do sleep 1; done", Limits(2, 1, 256))
        assert done.timed_out

    def test_memory_limit(self, environment: Environment) -> None:
        script = "node -e 'const a=[]; for(;;) a.push(Buffer.alloc(16e6, 1))'"
        done = _shell(environment, script)
        assert not done.timed_out
        assert done.exit_code != 0

    def test_process_limit(self, environment: Environment) -> None:
        script = "for i in $(seq 1 700); do sleep 5 & done 2>/tmp/errors; jobs -p | wc -l; kill $(jobs -p)"
        done = _shell(environment, script)
        assert int(done.log.split()[0] if done.log.split() else 0) < 600

    def test_flooding_the_output_of_the_container_is_harmless(self, environment: Environment) -> None:
        """The process can open the output of its container directly, past the log file."""
        done = _shell(environment, "timeout 10 cat /dev/zero > /proc/1/fd/1")
        assert done.report == b""

    def test_forged_header_does_not_crash_the_reader(self, environment: Environment) -> None:
        done = _shell(environment, "echo '0 0 5 5' > /proc/1/fd/1; echo real")
        assert done.report == b""


def _docker_answers(monkeypatch: pytest.MonkeyPatch, code: int, stderr: str) -> None:
    answers = iter([Finished(1, b"", "No such image"), Finished(code, b"", stderr)])
    monkeypatch.setattr(sandbox, "docker", lambda *_args, **_kwargs: next(answers))


def test_a_deleted_image_is_invalid_but_a_network_problem_is_not(monkeypatch: pytest.MonkeyPatch) -> None:
    _docker_answers(monkeypatch, 1, "manifest unknown: manifest unknown")
    with pytest.raises(EnvironmentUnavailable):
        sandbox.ensure_image("node@sha256:0")
    _docker_answers(monkeypatch, 1, "dial tcp: lookup registry-1.docker.io: no such host")
    with pytest.raises(InfrastructureError):
        sandbox.ensure_image("node@sha256:0")


@pytest.mark.parametrize(
    "entry",
    [
        {"resolved": "http://169.254.169.254/latest", "integrity": "sha512-x"},
        {"resolved": "git+ssh://git@github.com/a/b.git", "integrity": "sha512-x"},
        {"resolved": "https://registry.npmjs.org.evil.test/a", "integrity": "sha512-x"},
        {"resolved": "https://registry.npmjs.org/a/-/a-1.0.0.tgz"},
        {"link": True, "resolved": "../outside"},
    ],
)
def test_dependencies_only_come_from_the_public_registry(cart: SampleTask, entry: dict[str, object]) -> None:
    lock = json.dumps({"lockfileVersion": 3, "packages": {"": {}, "node_modules/a": entry}}).encode()
    with pytest.raises(SpecError):
        Environment(cart.spec, cart.base | {"package-lock.json": FileEntry(lock)})
