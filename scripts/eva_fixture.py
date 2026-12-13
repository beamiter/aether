"""Prepare only the private desktop used by native Eva journeys."""
import json
from pathlib import Path
import shutil


def allow_long_fixture_context(session, requests):
    """Keep long review fixtures inside the simulated provider's test budget."""
    path = (requests.parent / "provider.json").resolve(strict=True)
    if not path.is_relative_to(session.root.resolve(strict=True)) or not (
        path.parent / "provider-fixture-responses.json"
    ).is_file():
        raise RuntimeError("The Eva budget fixture requires a private simulated profile")
    provider = json.loads(path.read_text())
    provider["daily_budget_usd"] = 5
    path.write_text(json.dumps(provider))
    path.chmod(0o600)


def prepare_eva_fixture(session, wait):
    # Production daemons deliberately ignore the fixture environment variable.
    # Require positive acknowledgement before any UI may ask for a reply.
    wait("debug jcompaniond with simulated provider transport",
         lambda: b"SIMULATED fixture transport" in (session.root / "daemon.log").read_bytes(),
         timeout=5)
    prepare_aether_host(session)


def prepare_aether_host(session):
    # NativeSession opens a specific integrated jsh from the welcome page.
    # Do not let automatic startup create a second shell behind its back.
    session.env.update(AETHER_STARTUP="welcome", AETHER_AGENT_WORKSPACE="0")
    if not shutil.which("WebKitWebDriver", path=session.env["PATH"]):
        executable = shutil.which("WebKitWebDriver")
        if not executable:
            raise RuntimeError("The Eva fixture requires WebKitWebDriver on PATH")
        # The family driver restricts PATH to its private bin, /usr/bin and
        # /bin. Expose the chosen driver without inheriting the caller's PATH.
        (session.root / "bin/WebKitWebDriver").symlink_to(Path(executable).resolve(strict=True))
