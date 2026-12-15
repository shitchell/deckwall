"""Tests for app.auth: PIN hashing, sessions, API tokens, node token, request checks."""

import hashlib
import hmac
import os
import shutil
import tempfile
import unittest

from app import auth
from app.config import SECRET_NODE_TOKEN, SECRET_PIN, SECRET_TOKENS, Store
from app.httpd import Request


def req(headers=None, cookies=None):
    headers = dict(headers or {})
    if cookies:
        headers["cookie"] = "; ".join("%s=%s" % kv for kv in cookies.items())
    return Request("POST", "/api/x", {}, headers, b"", ("127.0.0.1", 1))


class PinHashTest(unittest.TestCase):
    def test_hash_and_verify(self):
        h = auth.hash_pin("1234", iterations=1000)
        self.assertTrue(h.startswith("pbkdf2_sha256$1000$"))
        self.assertNotIn("1234", h.split("$", 2)[2])
        self.assertTrue(auth.verify_pin("1234", h))
        self.assertFalse(auth.verify_pin("1235", h))

    def test_default_iterations_are_200k(self):
        self.assertEqual(auth.PIN_ITERATIONS, 200000)

    def test_same_pin_different_salt(self):
        self.assertNotEqual(
            auth.hash_pin("1", iterations=10), auth.hash_pin("1", iterations=10)
        )

    def test_malformed_hash_never_verifies(self):
        for bad in ("", "x", "pbkdf2_sha256$abc$00$00", "md5$1$00$00", None):
            self.assertFalse(auth.verify_pin("1234", bad))


class AuthTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.store = Store(self.dir)
        self.auth = auth.Auth(self.store, iterations=1000)

    def tearDown(self):
        shutil.rmtree(self.dir)

    def test_no_pin_means_open(self):
        self.assertFalse(self.auth.pin_set())
        self.assertTrue(self.auth.authenticated(req()))

    def test_set_and_clear_pin(self):
        self.auth.set_pin("4321")
        self.assertTrue(self.auth.pin_set())
        stored = self.store.secrets.get(SECRET_PIN)
        # Field-wise, not substring: a random hex salt/hash can contain "4321" by chance
        # (it did once on the K88, ~1 in 700 runs).
        self.assertTrue(stored.startswith("pbkdf2_sha256$"))
        self.assertNotIn("4321", stored.split("$"))
        self.assertNotEqual(stored, "4321")
        self.assertNotIn(SECRET_PIN, self.store.secrets.names())  # reserved, hidden
        self.assertTrue(self.auth.check_pin("4321"))
        self.assertFalse(self.auth.check_pin("0000"))
        self.assertFalse(self.auth.authenticated(req()))
        self.auth.set_pin(None)
        self.assertFalse(self.auth.pin_set())
        self.auth.set_pin(None)  # clearing twice is fine

    def test_bad_pin_values(self):
        for bad in ("", 1234, "x" * 200, ["1"]):
            with self.assertRaises(ValueError):
                self.auth.set_pin(bad)

    def test_session_cookie(self):
        self.auth.set_pin("1111")
        cookie = self.auth.new_session(days=1)
        self.assertTrue(self.auth.authenticated(req(cookies={"session": cookie})))
        self.assertFalse(
            self.auth.authenticated(req(cookies={"session": cookie + "x"}))
        )
        self.assertFalse(self.auth.authenticated(req(cookies={"session": "garbage"})))

    def test_session_expires(self):
        self.auth.set_pin("1111")
        now = [1000.0]
        self.auth.clock = lambda: now[0]
        cookie = self.auth.new_session(days=1)
        self.assertTrue(self.auth.authenticated(req(cookies={"session": cookie})))
        now[0] += 86400 + 1
        self.assertFalse(self.auth.authenticated(req(cookies={"session": cookie})))

    def test_changing_pin_invalidates_sessions(self):
        self.auth.set_pin("1111")
        cookie = self.auth.new_session(days=1)
        self.auth.set_pin("2222")
        self.assertFalse(self.auth.authenticated(req(cookies={"session": cookie})))

    def test_tokens(self):
        self.auth.set_pin("1111")
        token = self.auth.create_token("cli-host.lan")
        self.assertGreaterEqual(len(token), 32)
        self.assertNotIn(token, self.store.secrets.get(SECRET_TOKENS))  # hashed
        self.assertEqual(self.auth.token_names(), ["cli-host.lan"])
        ok = req({"authorization": "Bearer " + token})
        self.assertTrue(self.auth.authenticated(ok))
        self.assertFalse(self.auth.authenticated(req({"authorization": "Bearer nope"})))
        self.assertFalse(self.auth.authenticated(req({"authorization": token})))
        # re-creating a name replaces the old token
        token2 = self.auth.create_token("cli-host.lan")
        self.assertFalse(self.auth.authenticated(ok))
        self.assertTrue(
            self.auth.authenticated(req({"authorization": "Bearer " + token2}))
        )
        self.auth.delete_token("cli-host.lan")
        self.assertEqual(self.auth.token_names(), [])
        with self.assertRaises(KeyError):
            self.auth.delete_token("cli-host.lan")

    def test_bad_token_names(self):
        for bad in ("", "a b", "x" * 100, None, "../x"):
            with self.assertRaises(ValueError):
                self.auth.create_token(bad)

    def test_node_token(self):
        self.assertFalse(self.auth.node_token_set())
        self.assertFalse(self.auth.node_authenticated(req()))
        token = self.auth.set_node_token()
        self.assertTrue(self.auth.node_token_set())
        self.assertNotIn(SECRET_NODE_TOKEN, self.store.secrets.names())
        self.assertTrue(
            self.auth.node_authenticated(req({"authorization": "Bearer " + token}))
        )
        self.assertFalse(
            self.auth.node_authenticated(req({"authorization": "Bearer x" + token}))
        )
        self.assertEqual(self.auth.set_node_token("given-token-123"), "given-token-123")
        self.auth.clear_node_token()
        self.assertFalse(self.auth.node_token_set())

    def test_external_secret_change_is_seen(self):
        self.auth.set_pin("1111")
        other = auth.Auth(Store(self.dir), iterations=1000)
        other.set_pin(None)
        self.assertFalse(self.auth.pin_set())

    def test_login_throttle_per_ip_escalating(self):
        self.auth.set_pin("1111")
        now = [0.0]
        self.auth.clock = lambda: now[0]

        def fail(ip):
            self.assertIsNone(self.auth.begin_login(ip))
            self.auth.end_login(ip, False)

        for _ in range(auth.MAX_FAILURES):
            fail("1.1.1.1")
        wait = self.auth.begin_login("1.1.1.1")
        self.assertAlmostEqual(wait, auth.LOCKOUT)
        self.assertIsNone(self.auth.begin_login("2.2.2.2"))  # other IPs unaffected
        self.auth.end_login("2.2.2.2", True)
        now[0] += auth.LOCKOUT + 1
        for _ in range(auth.MAX_FAILURES):
            fail("1.1.1.1")
        self.assertAlmostEqual(self.auth.begin_login("1.1.1.1"), 2 * auth.LOCKOUT)
        now[0] += 2 * auth.LOCKOUT + 1
        self.assertIsNone(self.auth.begin_login("1.1.1.1"))
        self.auth.end_login("1.1.1.1", True)  # success resets the escalation
        for _ in range(auth.MAX_FAILURES):
            fail("1.1.1.1")
        self.assertAlmostEqual(self.auth.begin_login("1.1.1.1"), auth.LOCKOUT)

    def test_lockout_is_capped(self):
        self.auth.set_pin("1111")
        now = [0.0]
        self.auth.clock = lambda: now[0]
        for _ in range(12):
            for _ in range(auth.MAX_FAILURES):
                self.assertIsNone(self.auth.begin_login("ip"))
                self.auth.end_login("ip", False)
            wait = self.auth.begin_login("ip")
            self.assertLessEqual(wait, auth.MAX_LOCKOUT)
            now[0] += wait + 1
        self.assertEqual(wait, auth.MAX_LOCKOUT)

    def test_in_flight_attempts_count(self):
        self.auth.set_pin("1111")
        for _ in range(auth.MAX_FAILURES):
            self.assertIsNone(self.auth.begin_login("ip"))  # all still hashing
        self.assertIsNotNone(self.auth.begin_login("ip"))
        self.auth.end_login("ip", True)
        self.assertIsNone(self.auth.begin_login("ip"))

    # --- node proof (POST /api/node/prove, design 2026-12-15-node-follow) -----

    def test_prove_mac_is_hmac_sha256_over_label_name_address_and_nonce(self):
        want = hmac.new(
            b"k" * 43,
            b"node-prove|libre|10.0.0.202:8090|" + b"ab" * 16,
            hashlib.sha256,
        ).hexdigest()
        self.assertEqual(
            auth.prove_mac("k" * 43, "libre", "10.0.0.202:8090", "ab" * 16), want
        )

    def test_node_proof_needs_a_node_token(self):
        self.assertIsNone(self.auth.node_proof("libre", "10.0.0.2:8090", "ab" * 16))
        token = self.auth.set_node_token()
        self.assertEqual(
            self.auth.node_proof("libre", "10.0.0.2:8090", "ab" * 16),
            auth.prove_mac(token, "libre", "10.0.0.2:8090", "ab" * 16),
        )

    def test_node_proof_refuses_a_short_token(self):
        # A proof can be brute-forced offline: a short, hand-set token is never used.
        self.auth.set_node_token("x" * (auth.MIN_PROVE_TOKEN - 1))
        self.assertIsNone(self.auth.node_proof("libre", "10.0.0.2:8090", "ab" * 16))
        self.auth.set_node_token("x" * auth.MIN_PROVE_TOKEN)
        self.assertIsNotNone(self.auth.node_proof("libre", "10.0.0.2:8090", "ab" * 16))

    def test_prove_overall_cap_is_high(self):
        # A few flooding IPs must not starve a home's real attempt (review I1).
        self.assertGreaterEqual(auth.PROVE_TOTAL, 600)

    def test_prove_is_throttled_per_ip_and_overall(self):
        now = [0.0]
        self.auth.clock = lambda: now[0]
        for _ in range(auth.PROVE_PER_IP):
            self.assertIsNone(self.auth.begin_prove("1.1.1.1"))
        wait = self.auth.begin_prove("1.1.1.1")
        self.assertGreater(wait, 0)
        self.assertLessEqual(wait, auth.PROVE_WINDOW)
        self.assertIsNone(self.auth.begin_prove("2.2.2.2"))  # other IPs unaffected
        now[0] += auth.PROVE_WINDOW + 0.1
        self.assertIsNone(self.auth.begin_prove("1.1.1.1"))
        # Overall: many addresses together hit the global cap.
        now[0] += auth.PROVE_WINDOW + 0.1
        for i in range(auth.PROVE_TOTAL):
            self.assertIsNone(self.auth.begin_prove("10.0.%d.%d" % (i // 250, i % 250)))
        self.assertIsNotNone(self.auth.begin_prove("10.9.9.9"))

    def test_prove_throttle_remembers_a_bounded_number_of_ips(self):
        for i in range(auth.MAX_TRACKED + 50):
            self.auth.begin_prove("ip%d" % i)
        self.assertLessEqual(len(self.auth._proves), auth.MAX_TRACKED)

    def test_session_key_is_a_random_secret_rotated_with_the_pin(self):
        self.auth.set_pin("1111")
        key1 = self.store.secrets.get(auth.SESSION_KEY)
        self.assertEqual(len(key1), 64)
        self.assertNotIn(auth.SESSION_KEY, self.store.secrets.names())
        cookie = self.auth.new_session(days=1)
        self.auth.set_pin("1111")  # same PIN, new key
        self.assertNotEqual(self.store.secrets.get(auth.SESSION_KEY), key1)
        self.assertFalse(self.auth.authenticated(req(cookies={"session": cookie})))
        self.auth.set_pin(None)
        self.assertIsNone(self.store.secrets.get(auth.SESSION_KEY))

    def test_credentialed_ignores_pin(self):
        self.assertFalse(self.auth.credentialed(req()))
        token = self.auth.create_token("t")
        self.assertTrue(
            self.auth.credentialed(req({"authorization": "Bearer " + token}))
        )


if __name__ == "__main__":
    unittest.main()
