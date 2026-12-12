#!/usr/bin/env python3
"""Exercise the CLI contract and the existing native switches using fake storage."""

import argparse
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory


NATIVE_ID = "fixture-native-id-7448"
TAG = "fixture-private-tag-4290"
TOKEN = "fixture-private-access-5551"
REFRESH = "fixture-private-refresh-5521"
UNKNOWN_PLAN = "fixture-private-metadata-8100"
CURSOR_EMAIL = "cursor-fixture@example.invalid"
GEMINI_EMAIL = "gemini-fixture@example.invalid"
COPILOT_EMAIL = "copilot-fixture@example.invalid"
COPILOT_LOGIN = "fixture-private-login-9483"
INDEX_STEMS = {
    "cursor": "cursor_accounts",
    "gemini": "gemini_accounts",
    "copilot": "github_copilot_accounts",
}


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value), encoding="utf-8")


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def run(command, env):
    return subprocess.run(command, env=env, capture_output=True, text=True, timeout=15, check=False)


def status(cli, env, *args, exit_code=0):
    result = run([cli, "status", *args], env)
    assert result.returncode == exit_code, (args, exit_code, result.returncode)
    assert result.stderr == "" and len(result.stdout.splitlines()) == 1, args
    for private in (
        NATIVE_ID, TAG, TOKEN, REFRESH, CURSOR_EMAIL, GEMINI_EMAIL, COPILOT_EMAIL,
        COPILOT_LOGIN, UNKNOWN_PLAN, env["HOME"],
    ):
        assert private not in result.stdout, "private fixture value appeared in status JSON"
    response = json.loads(result.stdout)
    assert response["schema"] == "cockpit-tools.account-status"
    assert response["api_version"] == 1
    assert response["status"] == ("ok" if exit_code == 0 else "error")
    return response


def expect_error(cli, env, *args, exit_code, code, platform=None, capability=None):
    response = status(cli, env, *args, exit_code=exit_code)
    assert response.get("platform") == platform and "accounts" not in response
    assert response["error"]["code"] == code and response["error"]["message"]
    assert response["error"].get("capability") == capability


def read_fixture_status(cli, env, home, store):
    for platform in INDEX_STEMS:
        response = status(cli, env, platform, "--api-version", "1", "--require", "list")
        assert response["platform"] == platform and response["accounts"] == []
    assert list(home.iterdir()) == []

    common = {"id": NATIVE_ID, "created_at": 1700000000, "last_used": 1700000001, "tags": [TAG]}
    rows = {
        "cursor": [{**common, "email": CURSOR_EMAIL, "membership_type": " Pro_Student "}],
        "gemini": [{**common, "email": GEMINI_EMAIL, "plan_name": "Google AI Ultra"}],
        "copilot": [
            {**common, "github_login": COPILOT_LOGIN, "github_email": COPILOT_EMAIL,
             "copilot_plan": "individual_pro"},
            {**common, "id": NATIVE_ID + "-extra", "github_login": COPILOT_LOGIN,
             "copilot_plan": UNKNOWN_PLAN},
        ],
    }
    for platform, stem in INDEX_STEMS.items():
        write_json(store / (stem + ".json"), {"version": "1.0", "accounts": rows[platform]})
        detail = store / stem / (NATIVE_ID + ".json")
        detail.parent.mkdir()
        detail.write_text(TOKEN, encoding="utf-8")

    def snapshot():
        return {path.relative_to(home): (path.stat().st_mtime_ns, path.read_bytes())
                for path in home.rglob("*") if path.is_file()}

    before = snapshot()
    refs = set()
    expected_plans = {"cursor": ["pro"], "gemini": ["ultra"], "copilot": ["pro_plus", None]}
    for platform in INDEX_STEMS:
        response = status(cli, env, platform, "--api-version", "1")
        assert response["capabilities"] == {"list": True, "switch": platform != "copilot", "quota": False}
        assert [row["plan"] for row in response["accounts"]] == expected_plans[platform]
        for row in response["accounts"]:
            assert row.keys() == {"account_ref", "plan"}
            assert re.fullmatch(r"[0-9a-f]{64}", row["account_ref"])
            assert row["account_ref"] not in refs
            refs.add(row["account_ref"])
        assert status(cli, env, platform) == response
        expect_error(cli, env, platform, "--require", "quota", exit_code=2,
                     code="unsupported_operation", platform=platform, capability="quota")
    assert status(cli, env, "GITHUB-COPILOT") == status(cli, env, "github_copilot")
    expect_error(cli, env, "copilot", "--require", "switch", exit_code=2,
                 code="unsupported_operation", platform="copilot", capability="switch")
    expect_error(cli, env, "cursor", "--api-version", "99", exit_code=2, code="unsupported_version")
    expect_error(cli, env, UNKNOWN_PLAN, exit_code=2, code="unsupported_platform")
    assert snapshot() == before

    cursor_index = store / "cursor_accounts.json"
    saved_index = cursor_index.read_bytes()
    cursor_index.write_text(TOKEN, encoding="utf-8")
    expect_error(cli, env, "cursor", exit_code=4, code="invalid_store", platform="cursor")
    expect_error(cli, env, "cursor", "--require", "quota", exit_code=2,
                 code="unsupported_operation", platform="cursor", capability="quota")
    assert cursor_index.read_text(encoding="utf-8") == TOKEN
    cursor_index.unlink()
    os.mkfifo(cursor_index, 0o600)
    expect_error(cli, env, "cursor", exit_code=4, code="invalid_store", platform="cursor")
    cursor_index.unlink()
    cursor_index.write_bytes(saved_index)

    blocked_home = home.parent / "blocked-home"
    blocked_home.mkdir()
    (blocked_home / store.name).write_text("fixture path conflict", encoding="utf-8")
    expect_error(cli, {**env, "HOME": str(blocked_home)}, "cursor", exit_code=4,
                 code="store_unavailable", platform="cursor")

    if os.geteuid() != 0:
        cursor_index.chmod(0)
        try:
            expect_error(cli, env, "cursor", exit_code=3, code="access_denied", platform="cursor")
        finally:
            cursor_index.chmod(0o600)
    else:
        print("SKIP mode-based access_denied check for root")

    consumer = Path(__file__).resolve().parents[1] / "examples" / "account_status_client.py"
    command = [sys.executable, str(consumer), "--cli", cli]
    result = run([*command, "gemini", "--require", "switch"], env)
    assert result.returncode == 0, result.returncode
    response = status(cli, env, "gemini")
    assert json.loads(result.stdout) == {
        "platform": "gemini",
        "accounts": response["accounts"],
        "capabilities": {"list": True, "switch": True, "quota": False},
    }
    result = run([*command, "copilot", "--require", "switch"], env)
    assert result.returncode == 2 and not result.stdout
    assert result.stderr.startswith("unsupported_operation:")
    print("PASS native status and independent consumer for Cursor, Gemini and Copilot")
    return rows


def switch_fixture_accounts(cli, env, home, store, rows):
    for platform in ("cursor", "gemini"):
        stem = INDEX_STEMS[platform]
        detail = {**rows[platform][0], "access_token": TOKEN, "refresh_token": REFRESH}
        write_json(store / stem / (NATIVE_ID + ".json"), detail)

    cursor_root = "Library/Application Support/Cursor" if sys.platform == "darwin" else ".config/Cursor"
    cursor_db = home / cursor_root / "User" / "globalStorage" / "state.vscdb"
    cursor_db.parent.mkdir(parents=True)
    with sqlite3.connect(cursor_db) as connection:
        connection.execute("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT)")
        connection.execute("INSERT INTO ItemTable VALUES (?, ?)", ("fixture.setting", "kept"))
    result = run([cli, "list", "cursor"], env)
    assert result.returncode == 0 and CURSOR_EMAIL in result.stdout
    result = run([cli, "switch", "cursor", CURSOR_EMAIL], env)
    assert result.returncode == 0, ("cursor switch", result.returncode)
    with sqlite3.connect(cursor_db) as connection:
        items = dict(connection.execute("SELECT key, value FROM ItemTable"))
    assert items["cursorAuth/accessToken"] == TOKEN and items["cursorAuth/refreshToken"] == REFRESH
    assert items["cursorAuth/cachedEmail"] == CURSOR_EMAIL and items["fixture.setting"] == "kept"

    gemini_dir = home / ".gemini"
    previous_email = "previous-fixture@example.invalid"
    write_json(gemini_dir / "google_accounts.json", {"active": previous_email, "old": [GEMINI_EMAIL]})
    write_json(gemini_dir / "settings.json", {"theme": "fixture-theme"})
    result = run([cli, "switch", "gemini", NATIVE_ID], env)
    assert result.returncode == 0, ("gemini switch", result.returncode)
    assert read_json(gemini_dir / "oauth_creds.json") == {"access_token": TOKEN, "refresh_token": REFRESH}
    assert read_json(gemini_dir / "google_accounts.json") == {"active": GEMINI_EMAIL, "old": [previous_email]}
    settings = read_json(gemini_dir / "settings.json")
    assert settings["security"]["auth"]["selectedType"] == "oauth-personal"
    assert settings["theme"] == "fixture-theme"
    if sys.platform == "darwin":
        assert (home / "security-calls").read_text(encoding="utf-8") == "default-keychain\n"

    result = run([cli, "switch", "copilot", NATIVE_ID], env)
    assert result.returncode == 1 and "Use the desktop app" in result.stderr
    for platform in INDEX_STEMS:
        result = run([cli, "quota", platform], env)
        assert result.returncode == 1 and "Quota command is unavailable" in result.stderr
    print("PASS legacy Cursor and Gemini switches against fixture storage and legacy unsupported commands")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cli", required=True, help="path to the built cockpit-cli binary")
    args = parser.parse_args()
    cli = str(Path(args.cli).resolve(strict=True))
    if sys.platform not in ("darwin", "linux"):
        parser.error("This fixture isolates the native HOME on macOS and Linux.")
    if not __debug__:
        parser.error("Run this fixture with assertions enabled.")

    with TemporaryDirectory(prefix="cockpit-status-process-") as temporary:
        home = Path(temporary) / "home"
        home.mkdir()
        bin_dir = Path(temporary) / "bin"
        bin_dir.mkdir()
        # Prevent the native Gemini switch from invoking the actual macOS Keychain.
        security = bin_dir / "security"
        security.write_text('#!/bin/sh\nprintf "%s\\n" "$1" >> "$HOME/security-calls"\n'
                            '[ "$1" = default-keychain ] && exit 1\nexit 90\n', encoding="utf-8")
        security.chmod(0o700)
        env = {"HOME": str(home), "PATH": str(bin_dir), "TMPDIR": temporary}
        store = home / ".antigravity_cockpit"
        rows = read_fixture_status(cli, env, home, store)
        switch_fixture_accounts(cli, env, home, store, rows)


if __name__ == "__main__":
    main()
