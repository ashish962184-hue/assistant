import base64
import io
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import main as server_main  # noqa: E402


def make_png_data_url() -> str:
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), color=(24, 32, 48)).save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


class SolveCaptureTests(unittest.TestCase):
    def test_solve_capture_rejects_empty_image(self):
        client = TestClient(server_main.app)
        res = client.post("/solve-capture", json={"image": "", "prompt": "Explain"})
        self.assertEqual(res.status_code, 422)

    def test_solve_capture_returns_structured_code_response(self):
        client = TestClient(server_main.app)
        fake_payload = json.dumps({
            "type": "code",
            "title": "Two Sum",
            "language": "python",
            "approach": "Use a hash map to store seen complements.",
            "time_complexity": "O(n)",
            "space_complexity": "O(n)",
            "code": "def two_sum(nums, target):\n    seen = {}\n    for i, n in enumerate(nums):\n        if target - n in seen:\n            return [seen[target - n], i]\n        seen[n] = i\n",
            "answer": "Hash map lookup achieves linear time.",
        })

        with patch.object(server_main, "_gemini_keys", ["fake-key"]), \
             patch.object(server_main, "_groq_clients", []), \
             patch.object(server_main, "try_gemini", new=AsyncMock(return_value=fake_payload)):
            res = client.post(
                "/solve-capture",
                json={
                    "image": make_png_data_url(),
                    "prompt": "Solve in Python",
                    "language": "python",
                    "url": "https://leetcode.com/problems/two-sum/",
                },
            )

        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body["type"], "code")
        self.assertEqual(body["title"], "Two Sum")
        self.assertEqual(body["language"], "python")
        self.assertIn("two_sum", body["code"])
        self.assertEqual(body["time_complexity"], "O(n)")
        self.assertTrue(body["provider"].startswith("gemini-vision"))

    def test_windows_stealth_overlay_sets_wda_exclude_from_capture(self):
        if sys.platform != "win32":
            self.skipTest("Windows-only WDA_EXCLUDEFROMCAPTURE test")
        import tkinter as tk
        import stealth_overlay

        root = tk.Tk()
        root.withdraw()
        try:
            applied = stealth_overlay.apply_capture_exclusion(root)
            no_activate = stealth_overlay.apply_no_activate_style(root)
            self.assertTrue(applied, "SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE) should succeed on Windows")
            self.assertTrue(no_activate, "WS_EX_NOACTIVATE should be applied on Windows")
        finally:
            root.destroy()

    def test_overlay_command_and_state_roundtrip(self):
        client = TestClient(server_main.app)
        server_main._overlay_command_queue.clear()

        post_cmd = client.post("/overlay/command", json={"command": "scan_text", "mode": "code", "language": "cpp"})
        self.assertEqual(post_cmd.status_code, 200)

        pop1 = client.get("/overlay/command").json()
        self.assertEqual(pop1, {"command": "scan_text", "mode": "code", "language": "cpp", "speed": None})
        pop2 = client.get("/overlay/command").json()
        self.assertIsNone(pop2["command"])

        post_state = client.post(
            "/overlay/state",
            json={
                "results": [{"type": "mcq", "question": "Q1", "answer": "Option A"}],
                "provider": "groq",
                "qa": {"state": "RUNNING", "completed": 2},
            },
        )
        self.assertEqual(post_state.status_code, 200)
        state = client.get("/overlay/state").json()
        self.assertEqual(state["qa"]["state"], "RUNNING")
        self.assertEqual(state["results"][0]["answer"], "Option A")

    def test_strip_code_comments_removes_comments_preserves_directives_and_strings(self):
        cpp = '#include <iostream>\n// helper\nint main() {\n    const char* s = "// keep";\n    /* block */\n    return 0; // end\n}'
        cleaned = server_main.strip_code_comments(cpp, "cpp")
        self.assertIn("#include <iostream>", cleaned)
        self.assertIn('"// keep"', cleaned)
        self.assertNotIn("// helper", cleaned)
        self.assertNotIn("/* block */", cleaned)
        self.assertNotIn("// end", cleaned)

    def test_solve_capture_separates_multiple_files_and_strips_comments(self):
        client = TestClient(server_main.app)
        fake_payload = json.dumps({
            "type": "code",
            "title": "Express Backend",
            "language": "javascript",
            "approach": "Added GET /todos route in app.js and query in db.js.",
            "files": [
                {"filename": "app.js", "language": "javascript", "code": "// route\nconst express = require('express');\nmodule.exports = express();"},
                {"filename": "db.js", "language": "javascript", "code": "/* db */\nconst sqlite3 = require('sqlite3');\nmodule.exports = sqlite3;"},
            ],
            "code": "",
            "answer": "Separated into app.js and db.js.",
        })
        with patch.object(server_main, "_gemini_keys", ["fake-key"]), \
             patch.object(server_main, "_groq_clients", []), \
             patch.object(server_main, "try_gemini", new=AsyncMock(return_value=fake_payload)):
            res = client.post("/solve-capture", json={"image": make_png_data_url(), "mode": "code"})

        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(len(body["files"]), 2)
        self.assertEqual(body["files"][0]["filename"], "app.js")
        self.assertEqual(body["files"][1]["filename"], "db.js")
        self.assertNotIn("// route", body["files"][0]["code"])
        self.assertNotIn("/* db */", body["files"][1]["code"])


if __name__ == "__main__":
    unittest.main()
