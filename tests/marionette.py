#!/usr/bin/env python3
"""Cliente Marionette mínimo (sin Selenium) para probar el visor en Firefox.

Requiere un Firefox headless ya escuchando:
    firefox --headless --marionette

Uso:
    python3 tests/marionette.py --url http://127.0.0.1:8765/ --wait 8 \
        --eval "JSON.stringify(window.__visor.stats())" --out /tmp/view.png
"""
from __future__ import annotations

import argparse
import base64
import json
import socket
import sys
import time

HOST, PORT = "127.0.0.1", 2828


class Marionette:
    def __init__(self, host: str = HOST, port: int = PORT, timeout: float = 120) -> None:
        self.sock = socket.create_connection((host, port), timeout=timeout)
        self._read_packet()  # handshake
        self._id = 0

    def _read_packet(self):
        buf = b""
        while b":" not in buf:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise ConnectionError("Marionette cerró la conexión")
            buf += chunk
        length, rest = buf.split(b":", 1)
        length = int(length)
        while len(rest) < length:
            rest += self.sock.recv(65536)
        return json.loads(rest[:length])

    def command(self, name: str, params: dict | None = None):
        self._id += 1
        payload = json.dumps([0, self._id, name, params or {}]).encode()
        self.sock.sendall(str(len(payload)).encode() + b":" + payload)
        reply = self._read_packet()
        # [1, id, error, result]
        if reply[2]:
            raise RuntimeError(f"{name}: {reply[2]}")
        return reply[3]

    def close(self) -> None:
        try:
            self.command("WebDriver:DeleteSession")
        except Exception:  # noqa: BLE001
            pass
        self.sock.close()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url")
    ap.add_argument("--wait", type=float, default=5)
    ap.add_argument("--wait2", type=float, default=2)
    ap.add_argument("--script-timeout", type=float, default=30,
                    help="segundos que puede tardar --eval (promesas incluidas)")
    ap.add_argument("--eval", dest="expr")
    ap.add_argument("--eval2", dest="expr2")
    ap.add_argument("--actions", help="JSON de WebDriver:PerformActions (entrada real) antes de --eval")
    ap.add_argument("--actions2", help="JSON de WebDriver:PerformActions entre --eval y --eval2")
    ap.add_argument("--out")
    ap.add_argument("--save-eval", help="guarda el resultado de --eval (data URL) en este archivo")
    ap.add_argument("--width", type=int, default=1280)
    ap.add_argument("--height", type=int, default=800)
    args = ap.parse_args()

    m = Marionette(timeout=max(120, args.script_timeout + 30))
    try:
        m.command("WebDriver:NewSession", {"capabilities": {"alwaysMatch": {}}})
        m.command("WebDriver:SetTimeouts",
                  {"script": int(args.script_timeout * 1000), "pageLoad": 120000})
        m.command("WebDriver:SetWindowRect",
                  {"width": args.width, "height": args.height, "x": 0, "y": 0})
        if args.url:
            m.command("WebDriver:Navigate", {"url": args.url})
        time.sleep(args.wait)
        if args.actions:
            m.command("WebDriver:PerformActions", {"actions": json.loads(args.actions)})
            time.sleep(0.5)
        out = {}
        if args.expr:
            value = m.command("WebDriver:ExecuteScript",
                              {"script": f"return ({args.expr});",
                               "args": [], "sandbox": None}).get("value")
            if args.save_eval and isinstance(value, str) and value.startswith("data:"):
                header, _, payload = value.partition(",")
                with open(args.save_eval, "wb") as fh:
                    fh.write(base64.b64decode(payload))
                out["saved_eval"] = args.save_eval
            else:
                out["eval"] = value
            time.sleep(args.wait2)
        if args.actions2:
            m.command("WebDriver:PerformActions", {"actions": json.loads(args.actions2)})
            time.sleep(0.5)
        if args.expr2:
            value2 = m.command("WebDriver:ExecuteScript",
                               {"script": f"return ({args.expr2});",
                                "args": [], "sandbox": None}).get("value")
            if args.save_eval and isinstance(value2, str) and value2.startswith("data:"):
                header, _, payload = value2.partition(",")
                with open(args.save_eval, "wb") as fh:
                    fh.write(base64.b64decode(payload))
                out["saved_eval2"] = args.save_eval
            else:
                out["eval2"] = value2
            time.sleep(args.wait2)
        if args.out:
            shot = m.command("WebDriver:TakeScreenshot")
            value = shot.get("value") if isinstance(shot, dict) else shot
            with open(args.out, "wb") as fh:
                fh.write(base64.b64decode(value))
            out["screenshot"] = args.out
        print(json.dumps(out, indent=2, ensure_ascii=False))
    finally:
        m.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
