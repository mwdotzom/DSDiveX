#!/usr/bin/env python3
"""Zero-dependency Python client for the running DSDiveX control bridge.

Why this exists
---------------
`node scripts/ctl.mjs helper '<json>'` starts a fresh Node process for every
micro-action (~150-170 ms wall on Windows, measured 2026-12-26). A Python
caller that runs a whole phase in one process should import this module and
keep using one client instead of spawning the CLI per click/focus/capture:

    from dsd_bridge import BridgeClient
    bridge = BridgeClient()
    bridge.helper({"cmd": "front"})                 # ~2 ms
    bridge.helper({"cmd": "win", "action": "focus", "app": "wotblitz"})
    bridge.helper({"cmd": "click", "x": 655, "y": 973})
    bridge.sequence([...])                          # one request, many steps
    bridge.vision("path/to/image.png", "Read the cards as JSON")  # one provider call
    bridge.status()

If the caller must stay a CLI, `python scripts/dsd_bridge.py helper '{"cmd":"front"}'`
also avoids Node startup (the Python interpreter is still a spawn; prefer importing).

Protocol: loopback HTTP only, Authorization: Bearer <token> from the discovery
file (DSD_CONTROL_FILE or the platform default). No third-party packages.
"""
from __future__ import annotations

import argparse
import http.client
import json
import os
import sys
import time
from pathlib import Path
from urllib.parse import urlparse


class BridgeError(RuntimeError):
    pass


def default_discovery_path() -> Path:
    override = os.environ.get("DSD_CONTROL_FILE")
    if override:
        return Path(override)
    if os.name == "nt":
        base = Path(os.environ.get("APPDATA") or (Path.home() / "AppData" / "Roaming"))
        return base / "dsdivex-mac" / "control.json"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "dsdivex-mac" / "control.json"
    return Path.home() / ".config" / "dsdivex-mac" / "control.json"


class BridgeClient:
    """Persistent-client facade over the bridge; one local HTTP connection per request."""

    def __init__(self, discovery_path: str | os.PathLike | None = None, timeout: float = 60.0):
        path = Path(discovery_path) if discovery_path else default_discovery_path()
        try:
            raw = json.loads(path.read_text(encoding="utf-8-sig"))
        except FileNotFoundError as exc:
            raise BridgeError(
                f"DSDiveX control discovery file not found: {path}\n"
                "Start DSDiveX first (for example: npm start), or set DSD_CONTROL_FILE."
            ) from exc
        except Exception as exc:
            raise BridgeError(f"cannot read DSDiveX discovery file {path}: {exc}") from exc
        if not isinstance(raw, dict):
            raise BridgeError(f"invalid DSDiveX discovery data in {path}: expected an object")
        url = raw.get("url") or (f"http://{raw.get('host')}:{raw.get('port')}" if raw.get("port") else "")
        parsed = urlparse(url)
        if not parsed.hostname or not parsed.port:
            raise BridgeError(f"invalid DSDiveX bridge url in {path}: {url!r}")
        token = raw.get("token")
        if not isinstance(token, str) or not token:
            raise BridgeError(f"missing token in DSDiveX discovery file {path}")
        self.discovery_file = str(path)
        self.host = parsed.hostname
        self.port = parsed.port
        self.token = token
        self.timeout = float(timeout)

    def _request(self, method: str, path: str, body: dict | None = None, timeout: float | None = None):
        data = None if body is None else json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        headers = {"Authorization": f"Bearer {self.token}", "Accept": "application/json"}
        if data is not None:
            headers["Content-Type"] = "application/json"
            headers["Content-Length"] = str(len(data))
        conn = http.client.HTTPConnection(self.host, self.port, timeout=timeout or self.timeout)
        try:
            conn.request(method, path, body=data, headers=headers)
            resp = conn.getresponse()
            raw = resp.read()
            status = resp.status
        except (OSError, http.client.HTTPException) as exc:
            raise BridgeError(f"DSDiveX bridge connection failed ({self.host}:{self.port}): {exc}") from exc
        finally:
            try:
                conn.close()
            except Exception:
                pass
        try:
            payload = json.loads(raw.decode("utf-8")) if raw else None
        except Exception as exc:
            raise BridgeError(f"bridge returned invalid JSON (HTTP {status}): {raw[:200]!r}") from exc
        if status >= 400:
            raise BridgeError(f"bridge HTTP {status}: {json.dumps(payload, ensure_ascii=False)[:500]}")
        return payload

    def status(self) -> dict:
        return self._request("GET", "/v1/status")

    def start(self, goal: str) -> dict:
        return self._request("POST", "/v1/start", {"goal": goal})

    def interject(self, text: str) -> dict:
        return self._request("POST", "/v1/interject", {"text": text})

    def stop(self) -> dict:
        return self._request("POST", "/v1/stop", {})

    def helper(self, payload: dict, timeout: float | None = None):
        command = dict(payload)
        command.pop("id", None)
        if not isinstance(command.get("cmd"), str) or not command["cmd"].strip():
            raise BridgeError("helper payload requires a non-empty cmd field")
        command["cmd"] = command["cmd"].strip()
        return self._request("POST", "/v1/helper", command, timeout=timeout)

    def sequence(self, steps: list, timeout: float | None = None, continue_on_error: bool = False):
        body = {"cmd": "sequence", "steps": list(steps)}
        if continue_on_error:
            body["continue_on_error"] = True
        return self._request("POST", "/v1/helper", body, timeout=timeout)

    def front(self, timeout: float | None = None) -> dict:
        return self.helper({"cmd": "front"}, timeout=timeout)

    def front_name(self, timeout: float | None = None) -> str:
        r = self.front(timeout=timeout)
        return str(((r or {}).get("front") or {}).get("name") or "")

    def vision(self, image_path: str | os.PathLike, prompt: str, max_tokens: int | None = None,
               model: str | None = None, timeout: float | None = None,
               max_width: int | None = None, preserve: bool = False) -> dict:
        body = {"path": str(image_path), "prompt": str(prompt)}
        if max_tokens is not None:
            body["max_tokens"] = int(max_tokens)
        if model:
            body["model"] = str(model)
        if max_width is not None:
            body["max_width"] = int(max_width)
        if preserve:
            body["preserve"] = True
        return self._request("POST", "/v1/vision", body, timeout=timeout)


def _load_json_arg(raw: str):
    if raw == "-":
        raw = sys.stdin.read()
    elif raw.startswith("@"):
        raw = Path(raw[1:]).read_text(encoding="utf-8")
    try:
        return json.loads(raw)
    except Exception as exc:
        raise BridgeError(f"invalid JSON argument: {exc}") from exc


def main(argv=None) -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    parser = argparse.ArgumentParser(description="Python client for the running DSDiveX control bridge")
    parser.add_argument("--discovery", default=None, help="path to control.json (default: DSD_CONTROL_FILE/platform default)")
    parser.add_argument("--timeout", type=float, default=60.0, help="request timeout seconds (default 60)")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("status", help="GET /v1/status")
    sub.add_parser("front", help="fast foreground snapshot")
    p_helper = sub.add_parser("helper", help="POST one helper command JSON object")
    p_helper.add_argument("payload", help="JSON object, '-' for stdin, or @path")
    p_seq = sub.add_parser("sequence", help="POST an ordered sequence of helper steps")
    p_seq.add_argument("payload", help="JSON array/object, '-' for stdin, or @path")
    p_seq.add_argument("--continue-on-error", action="store_true")
    p_vision = sub.add_parser("vision", help="POST /v1/vision one image+prompt request")
    p_vision.add_argument("--image", required=True, help="local image path")
    p_vision.add_argument("--prompt", required=True, help="vision prompt")
    p_vision.add_argument("--max-tokens", type=int, default=None)
    p_vision.add_argument("--model", default=None)
    p_vision.add_argument("--max-width", type=int, default=None, help="downscale width before upload (0 sends original; server default 1024)")
    p_vision.add_argument("--preserve", action="store_true", help="send the full-resolution image (disables server downscale)")
    args = parser.parse_args(argv)
    t0 = time.perf_counter()
    try:
        client = BridgeClient(args.discovery, timeout=args.timeout)
        if args.command == "status":
            out = client.status()
        elif args.command == "front":
            out = client.front()
        elif args.command == "helper":
            out = client.helper(_load_json_arg(args.payload))
        elif args.command == "vision":
            out = client.vision(args.image, args.prompt, max_tokens=args.max_tokens, model=args.model,
                                timeout=args.timeout, max_width=args.max_width, preserve=args.preserve)
        else:
            parsed = _load_json_arg(args.payload)
            steps = parsed if isinstance(parsed, list) else parsed.get("steps")
            out = client.sequence(steps, continue_on_error=args.continue_on_error)
        elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)
        print(json.dumps({"ok": True, "elapsed_ms": elapsed_ms, "result": out}, ensure_ascii=False))
        return 0
    except BridgeError as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
