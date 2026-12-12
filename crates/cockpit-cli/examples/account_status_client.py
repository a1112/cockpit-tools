#!/usr/bin/env python3
"""Read the Cockpit account status contract through an independent CLI process."""

import argparse
import json
import subprocess
import sys


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("platform", choices=("cursor", "gemini", "copilot"))
    parser.add_argument("--cli", default="cockpit-cli", help="CLI binary path or name on PATH")
    parser.add_argument("--require", choices=("list", "switch", "quota"))
    args = parser.parse_args()

    command = [args.cli, "status", args.platform, "--api-version", "1"]
    if args.require:
        command.extend(["--require", args.require])

    try:
        result = subprocess.run(command, capture_output=True, text=True, timeout=10, check=False)
        response = json.loads(result.stdout)
    except (OSError, subprocess.TimeoutExpired, ValueError) as error:
        print(f"Could not read the Cockpit CLI response ({type(error).__name__}).", file=sys.stderr)
        return 1

    if (
        not isinstance(response, dict)
        or response.get("schema") != "cockpit-tools.account-status"
        or response.get("api_version") != 1
    ):
        print("Unexpected Cockpit CLI response contract.", file=sys.stderr)
        return 1

    if response.get("status") == "error" and result.returncode in (2, 3, 4):
        error = response.get("error")
        if isinstance(error, dict) and isinstance(error.get("code"), str):
            print(f"{error['code']}: {error.get('message', '')}", file=sys.stderr)
            return result.returncode

    if response.get("status") == "ok" and result.returncode == 0:
        accounts = response.get("accounts")
        capabilities = response.get("capabilities")
        if (
            response.get("platform") == args.platform
            and isinstance(accounts, list)
            and isinstance(capabilities, dict)
            and all(isinstance(account, dict) and isinstance(account.get("account_ref"), str)
                    for account in accounts)
        ):
            print(json.dumps({
                "platform": args.platform,
                "accounts": [{"account_ref": account["account_ref"], "plan": account.get("plan")}
                             for account in accounts],
                "capabilities": {name: capabilities.get(name) for name in ("list", "switch", "quota")},
            }, sort_keys=True))
            return 0

    print("Unexpected Cockpit CLI response or exit status.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
