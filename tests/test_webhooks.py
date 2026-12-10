"""Tests for app.webhooks: filtered delivery, templated bodies, secrets, reloads."""

import asyncio
import http.server
import json
import os
import shutil
import tempfile
import threading
import unittest

from app.config import Store, ValidationError
from app.events import Bus
from app.webhooks import Webhooks


class Sink:
    def __init__(self, status=200):
        self.got = []
        self.status = status
        sink = self

        class H(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                n = int(self.headers.get("Content-Length") or 0)
                sink.got.append(
                    {
                        "path": self.path,
                        "ctype": self.headers.get("Content-Type"),
                        "auth": self.headers.get("Authorization"),
                        "body": self.rfile.read(n).decode(),
                    }
                )
                self.send_response(sink.status)
                self.send_header("Content-Length", "0")
                self.end_headers()

            def log_message(self, *a):
                pass

        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = "http://127.0.0.1:%d" % self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


async def wait_for(pred, timeout=3.0):
    for _ in range(int(timeout / 0.02)):
        if pred():
            return True
        await asyncio.sleep(0.02)
    return False


class WebhooksTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.store = Store(self.dir)
        self.sink = Sink()

    def tearDown(self):
        self.sink.close()
        shutil.rmtree(self.dir)

    def test_filtered_json_and_text_delivery(self):
        self.store.secrets.set("ntfy_token", "s3cret")
        self.store.put(
            "webhooks",
            "all-actions",
            {
                "id": "all-actions",
                "url": self.sink.url + "/json",
                "when": "type == 'action.done'",
            },
        )
        self.store.put(
            "webhooks",
            "ntfy",
            {
                "id": "ntfy",
                "url": self.sink.url + "/{{ event.source }}",
                "when": "type == 'action.done'",
                "headers": {"Authorization": "Bearer {{secret:ntfy_token}}"},
                "body": "checked {{ event.args.text }}",
            },
        )
        self.store.put(
            "webhooks",
            "off",
            {"id": "off", "url": self.sink.url + "/off", "enabled": False},
        )
        bus = Bus()
        hooks = Webhooks(self.store, bus)

        async def go():
            await hooks.start()
            bus.emit("source.changed", source="x", state="ok")
            bus.emit(
                "action.done", source="todo", action="toggle", args={"text": "milk"}
            )
            ok = await wait_for(lambda: len(self.sink.got) >= 2)
            await asyncio.sleep(0.1)
            await hooks.stop()
            return ok

        self.assertTrue(asyncio.run(go()))
        by_path = {g["path"]: g for g in self.sink.got}
        self.assertEqual(sorted(by_path), ["/json", "/todo"])
        event = json.loads(by_path["/json"]["body"])["event"]
        self.assertEqual((event["type"], event["source"]), ("action.done", "todo"))
        self.assertEqual(by_path["/json"]["ctype"], "application/json")
        self.assertEqual(by_path["/todo"]["body"], "checked milk")
        self.assertTrue(by_path["/todo"]["ctype"].startswith("text/plain"))
        self.assertEqual(by_path["/todo"]["auth"], "Bearer s3cret")

    def test_failures_are_counted_not_retried_and_reload_works(self):
        self.sink.status = 500
        bus = Bus()
        hooks = Webhooks(self.store, bus)

        async def go():
            await hooks.start()
            self.store.put("webhooks", "h", {"id": "h", "url": self.sink.url + "/a"})
            await hooks.reload("h")
            bus.emit("x.y")
            await wait_for(lambda: hooks.failed == 1)
            self.store.delete("webhooks", "h")
            await hooks.reload("h")
            bus.emit("x.z")
            await asyncio.sleep(0.2)
            await hooks.stop()

        asyncio.run(go())
        self.assertEqual(hooks.failed, 1)
        self.assertEqual(len(self.sink.got), 1)

    def test_backoff_schedule(self):
        hooks = Webhooks(self.store, Bus())
        self.assertEqual(
            [hooks.backoff(n) for n in range(5)], [0.0, 1.0, 2.0, 4.0, 8.0]
        )
        self.assertEqual(hooks.backoff(100), 600.0)

    def test_consecutive_failures_pause_the_webhook(self):
        self.sink.status = 500
        self.store.put("webhooks", "h", {"id": "h", "url": self.sink.url + "/a"})
        bus = Bus()
        hooks = Webhooks(self.store, bus, backoff_base=0.5)

        async def go():
            await hooks.start()
            bus.emit("x.one")
            bus.emit("x.two")
            await wait_for(lambda: hooks.failed == 1)
            await asyncio.sleep(0.2)
            early = len(self.sink.got)
            await wait_for(lambda: hooks.failed == 2)
            await hooks.stop()
            return early

        self.assertEqual(asyncio.run(go()), 1)
        self.assertEqual(len(self.sink.got), 2)

    def test_reserved_secrets_are_not_rendered(self):
        self.store.secrets.set("_auth.pin", "HASH", reserved=True)
        self.store.secrets.set("ok", "fine")
        hooks = Webhooks(self.store, Bus())
        hook = {
            "url": self.sink.url + "/s",
            "body": "{{secret:_auth.pin}}|{{secret:ok}}",
        }
        self.assertTrue(hooks.deliver("s", hook, {"id": 1, "type": "x.y"}))
        self.assertEqual(self.sink.got[-1]["body"], "|fine")

    def test_body_sees_the_system_settings(self):
        hooks = Webhooks(self.store, Bus())
        hook = {"url": self.sink.url + "/s", "body": "{{ settings.units }}"}
        self.assertTrue(hooks.deliver("s", hook, {"id": 1, "type": "x.y"}))
        self.assertEqual(self.sink.got[-1]["body"], "metric")

    def test_bad_when_disables_hook(self):
        # A save refuses a bad `when` (config._validate_webhook); a file edited by hand
        # can still hold one, and then the webhook is skipped (logged), not crashed.
        bad = {"id": "bad", "url": self.sink.url, "when": "type =="}
        with self.assertRaises(ValidationError):
            self.store.put("webhooks", "bad", bad)
        os.makedirs(os.path.join(self.store.dir, "webhooks"), exist_ok=True)
        with open(os.path.join(self.store.dir, "webhooks", "bad.json"), "w") as f:
            json.dump(bad, f)
        hooks = Webhooks(self.store, Bus())

        async def go():
            with self.assertLogs("app.webhooks", "ERROR"):
                await hooks.start()
            n = len(hooks._tasks)
            await hooks.stop()
            return n

        self.assertEqual(asyncio.run(go()), 0)


if __name__ == "__main__":
    unittest.main()
