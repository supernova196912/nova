#!/usr/bin/env python3
"""Serve Peliskong's local web UI and remote catalog files on localhost."""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import re
import urllib.error
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlencode, unquote, urlsplit


PROJECT_ROOT = Path(__file__).resolve().parent
STATIC_ROOTS = {
    "web": (PROJECT_ROOT / "web").resolve(),
    "remote": (PROJECT_ROOT / "remote").resolve(),
}
TMDB_API_PREFIX = "/api/tmdb"


def tmdb_cache_ttl(path: str) -> int:
    clean = path.lstrip("/")
    if re.match(r"^trending/", clean):
        return 1800
    if re.fullmatch(r"(movie|tv)/\d+(/season/\d+)?", clean):
        return 21600
    if re.fullmatch(r"(movie|tv)/\d+/(credits|videos|recommendations|similar|watch/providers|external_ids|keywords|release_dates|content_ratings)", clean):
        return 21600
    if re.match(r"^person/\d+", clean):
        return 21600
    if re.match(r"^genre/", clean):
        return 86400
    if re.match(r"^search/", clean):
        return 600
    return 3600

def _clean_env_value(value: str) -> str:
    return value.strip().lstrip("\ufeff").strip().strip("\"'").strip()


def get_env_value(name: str) -> str:
    """Read a setting from the process environment or the private local .env."""
    value = _clean_env_value(os.environ.get(name, ""))
    if value:
        return value
    env_file = PROJECT_ROOT / ".env"
    if not env_file.is_file():
        return ""
    for line in env_file.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip().lstrip("\ufeff")
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, candidate = line.split("=", 1)
        if key.strip().lstrip("\ufeff") == name:
            return _clean_env_value(candidate)
    return ""

class PeliskongHandler(SimpleHTTPRequestHandler):
    """Expose only web/ and remote/, never the rest of the project tree."""

    def translate_path(self, path: str) -> str:
        request_path = unquote(urlsplit(path).path)
        parts = [part for part in request_path.split("/") if part]

        if not parts or parts[0] not in STATIC_ROOTS:
            return str(PROJECT_ROOT / "__not_found__")

        root = STATIC_ROOTS[parts[0]]
        target = root.joinpath(*parts[1:]).resolve()
        try:
            target.relative_to(root)
        except ValueError:
            return str(PROJECT_ROOT / "__not_found__")

        if target.is_dir():
            target = target / "index.html"
        return str(target)

    def do_GET(self) -> None:
        parsed = urlsplit(self.path)
        if parsed.path == "/":
            self.send_response(302)
            self.send_header("Location", "/web/")
            self.end_headers()
            return

        if parsed.path == TMDB_API_PREFIX or parsed.path.startswith(TMDB_API_PREFIX + "/"):
            self.proxy_tmdb()
            return

        if parsed.path == "/api/stream":
            # External embed extraction/proxying is intentionally unsupported.
            payload = {
                "error": "stream_resolution_unavailable",
                "message": "Use a provider-authorized direct media URL.",
            }
            body = json.dumps(payload).encode("utf-8")
            self.send_response(501)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if parsed.path.startswith("/web/") or parsed.path.startswith("/remote/"):
            super().do_GET()
            return

        self.send_error(404, "Not found")

    def do_POST(self) -> None:
        self.send_error(404, "Not found")

    def do_HEAD(self) -> None:
        self.send_error(404, "Not found")

    def do_OPTIONS(self) -> None:
        parsed = urlsplit(self.path)
        if parsed.path == TMDB_API_PREFIX or parsed.path.startswith(TMDB_API_PREFIX + "/"):
            self.send_response(204)
            self.add_tmdb_cors_headers()
            self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Accept, Content-Type")
            self.send_header("Access-Control-Max-Age", "86400")
            self.end_headers()
            return
        self.send_error(404, "Not found")

    def add_tmdb_cors_headers(self) -> None:
        origin = self.headers.get("Origin", "")
        allowed = {"https://localhost", "http://localhost", "capacitor://localhost"}
        allowed.update(filter(None, (item.strip() for item in get_env_value("CINENOVA_ALLOWED_ORIGINS").split(","))))
        if origin in allowed:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")

    def proxy_tmdb(self) -> None:
        """Relay read-only TMDB API calls while keeping its credential server-side."""
        parsed = urlsplit(self.path)
        relative_path = parsed.path[len(TMDB_API_PREFIX):]
        if not relative_path or not re.fullmatch(r"/[A-Za-z0-9_./-]+", relative_path) or ".." in relative_path.split("/"):
            self.send_error(400, "Invalid TMDB path")
            return

        api_key = get_env_value("TMDB_API_KEY")
        if not api_key:
            self.send_error(503, "TMDB is not configured on the server")
            return

        upstream_url = "https://api.themoviedb.org/3" + relative_path
        if parsed.query:
            upstream_url += "?" + parsed.query
        headers = {"Accept": "application/json", "User-Agent": "CINENOVA/1.0"}
        if re.fullmatch(r"eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+", api_key):
            headers["Authorization"] = "Bearer " + api_key
        else:
            separator = "&" if "?" in upstream_url else "?"
            upstream_url += separator + urlencode({"api_key": api_key})

        try:
            upstream = urllib.request.urlopen(urllib.request.Request(upstream_url, headers=headers), timeout=20)
        except urllib.error.HTTPError as error:
            upstream = error
        except Exception:
            self.send_error(502, "TMDB is temporarily unavailable")
            return

        try:
            payload = upstream.read(8_000_001)
            if len(payload) > 8_000_000:
                self.send_error(502, "TMDB response is too large")
                return
            self.send_response(getattr(upstream, "status", upstream.code))
            self.send_header("Content-Type", upstream.headers.get("Content-Type", "application/json; charset=utf-8"))
            self.send_header("Content-Length", str(len(payload)))
            ttl = tmdb_cache_ttl(relative_path)
            self.send_header("Cache-Control", f"public, max-age={ttl}")
            self._cache_control_set = True
            self.add_tmdb_cors_headers()
            self.end_headers()
            self.wfile.write(payload)
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            upstream.close()

    def end_headers(self) -> None:
        if not getattr(self, "_cache_control_set", False):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()


def main() -> None:
    parser = argparse.ArgumentParser(description="Serve Peliskong web and remote assets locally.")
    parser.add_argument("--host", default="127.0.0.1", help="Bind address (default: localhost only)")
    parser.add_argument("--port", type=int, default=8000, help="HTTP port (default: 8000)")
    args = parser.parse_args()

    # In the standalone nova copy the remote catalog folder is optional.
    missing = [name for name in ("web",) if not STATIC_ROOTS[name].is_dir()]
    if missing:
        parser.error("missing required directory/directories: " + ", ".join(missing))

    mimetypes.add_type("application/json", ".json")
    server = ThreadingHTTPServer((args.host, args.port), PeliskongHandler)
    print(f"Peliskong local server: http://{args.host}:{args.port}/web/")
    print("Serving /web/, /remote/ and /api/tmdb/. Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping server...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
