import asyncio
import os
import unittest
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError
import main


class GeneralQuestionTests(unittest.IsolatedAsyncioTestCase):
    async def test_local_only_never_uses_cloud(self):
        with patch.object(main, "get_groq_client", return_value=object()), patch.object(main, "_gemini_keys", ["test"]), \
             patch.object(main, "try_groq", AsyncMock()) as groq, patch.object(main, "try_gemini", AsyncMock()) as gemini, \
             patch.object(main, "try_ollama", AsyncMock(return_value="A hash table maps keys to values.")) as local:
            result = await main.ask_general_question(main.GeneralQuestion(question="Explain hash tables."))
        self.assertIn("hash table", result["answer"])
        self.assertTrue(result["provider"].startswith("Local Ollama"))
        self.assertFalse(result["live_web_access"])
        self.assertFalse(result["independently_verified"])
        groq.assert_not_awaited()
        gemini.assert_not_awaited()
        self.assertEqual(local.await_args.args[0][-1]["content"], "Explain hash tables.")

    async def test_local_first_even_when_cloud_allowed(self):
        with patch.object(main, "get_groq_client", return_value=object()), patch.object(main, "_gemini_keys", ["test"]), \
             patch.object(main, "try_groq", AsyncMock()) as groq, patch.object(main, "try_gemini", AsyncMock()) as gemini, \
             patch.object(main, "try_ollama", AsyncMock(return_value="221")) as local:
            result = await main.ask_general_question(main.GeneralQuestion(question="What is 17 * 13?", allow_cloud=True))
        self.assertEqual(result["answer"], "221")
        self.assertTrue(result["provider"].startswith("Local Ollama"))
        local.assert_awaited_once()
        groq.assert_not_awaited()
        gemini.assert_not_awaited()

    async def test_cloud_opt_in_fallback(self):
        with patch.object(main, "get_groq_client", return_value=object()), patch.object(main, "_gemini_keys", ["test"]), \
             patch.object(main, "_groq_disabled_until", 0.0), \
             patch.object(main, "try_ollama", AsyncMock(side_effect=RuntimeError("ollama offline"))) as local, \
             patch.object(main, "try_groq", AsyncMock(side_effect=RuntimeError("unavailable"))) as groq, \
             patch.object(main, "try_gemini", AsyncMock(return_value="Example explanation")) as gemini:
            result = await main.ask_general_question(main.GeneralQuestion(question="Explain lighting.", allow_cloud=True))
        self.assertTrue(result["provider"].startswith("Gemini"))
        local.assert_awaited_once()
        groq.assert_awaited_once()
        gemini.assert_awaited_once()

    async def test_math_general_and_code_explanation_questions(self):
        cases = [
            ("Solve 2x + 6 = 14", "x = 4"),
            ("Explain why the sky looks blue.", "Rayleigh scattering scatters shorter blue wavelengths."),
            ("Explain what `Array.prototype.reduce` does in JavaScript.", "It folds array elements into one accumulator value."),
        ]
        for question, expected in cases:
            with self.subTest(question=question), patch.object(main, "try_ollama", AsyncMock(return_value=expected)) as local:
                result = await main.ask_general_question(main.GeneralQuestion(question=question))
            self.assertEqual(result["answer"], expected)
            self.assertEqual(local.await_args.args[0][-1]["content"], question)
            self.assertFalse(result["independently_verified"])
            self.assertFalse(result["live_web_access"])

    async def test_failure_no_fabricated_answer_and_no_secret_leak(self):
        with patch.object(main, "try_ollama", AsyncMock(side_effect=RuntimeError("secret gsk_private"))):
            with self.assertRaises(HTTPException) as error:
                await main.ask_general_question(main.GeneralQuestion(question="Explain gravity"))
        self.assertEqual(error.exception.status_code, 503)
        self.assertNotIn("gsk_private", str(error.exception.detail))
        self.assertIn("No answer was fabricated", error.exception.detail["message"])

    async def test_empty_answer_rejected_and_blank_question(self):
        with patch.object(main, "try_ollama", AsyncMock(return_value="  ")):
            with self.assertRaises(HTTPException):
                await main.ask_general_question(main.GeneralQuestion(question="Explain gravity"))
        for prompt in ["  ", "x"*12001]:
            with self.assertRaises(ValidationError):
                main.GeneralQuestion(question=prompt)

    def test_http_route_preserves_access_guards(self):
        with patch.dict(os.environ, {"ASSISTANT_API_TOKEN":"fixture-only"}, clear=False), \
             patch.object(main, "try_ollama", AsyncMock(return_value="fixture")):
            # Do not open a real listener or use configured cloud providers.
            client=TestClient(main.app)
            payload={"question":"What is a queue?"}
            self.assertEqual(client.post("/ask",json=payload).status_code,401)
            self.assertEqual(client.post("/ask",json=payload,headers={"origin":"https://untrusted.test","x-assistant-token":"fixture-only"}).status_code,403)
            result=client.post("/ask",json=payload,headers={"x-assistant-token":"fixture-only"})
            self.assertEqual(result.status_code,200)
            self.assertEqual(result.json()["answer"],"fixture")