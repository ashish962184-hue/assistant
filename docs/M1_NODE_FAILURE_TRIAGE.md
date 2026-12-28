# M1 Node regression triage

Run: `npm test`, 2026-12-18, 289 tests: 258 passed, 31 failed. This file classifies every failure in that run. “Retired” means the assertion expects the v2 assessment completion behavior removed for 3.0. These failures still block M1 until their tests are replaced with meaningful 3.0 coverage and the full suite passes.

| Test file | Failed assertion | Classification | Replacement or fix |
| --- | --- | --- | --- |
| automation-shortcut.test.cts | Alt A starts once without changing the closed panel, then pauses and resumes the same run | Retired | Assert shortcut cannot start an assessment run. |
| automation-shortcut.test.cts | Alt+A starts a supported website without a confirmation dialog or startup notice | Retired | Assert no task starts without authorization. |
| automation-shortcut.test.cts | the shortcut pauses and resumes an active journal without starting a second request | Retired | Assert journal completion cannot start. |
| automation-shortcut.test.cts | shortcut start failures produce an error state rather than an unhandled rejection | Outdated expectation | Assert retired shortcut gives a clear notice. |
| automation-shortcut.test.cts | legacy Alt Shift A remains available | Retired | Assert shortcut no longer triggers assessment automation. |
| coding-batch.test.cts | direct Start solves the open question without returning to the list (old accepted result=false) | Retired | Assert guided coding assistance leaves editor and submission untouched. |
| coding-batch.test.cts | direct Start solves the open question without returning to the list (old accepted result=true) | Retired | Same replacement with completed fixture. |
| coding-batch.test.cts | Start on the problem list still begins the filtered batch | Retired | Assert list context can be read only with permission. |
| coding-batch.test.cts | batch opens an unattempted question and persists list return after passing | Retired | Assert no automatic navigation. |
| coding-batch.test.cts | batch opens an unattempted question and does not advance after failure | Retired | Assert no submission or navigation after analysis error. |
| coding-batch.test.cts | starting on a course coding practice question advances to the next unsolved question and completes the practice | Retired | Assert tutoring response only. |
| coding-batch.test.cts | starting on Accepted Submissions tab with Next advances directly to next coding question | Retired | Assert no automatic tab navigation. |
| journal-automation.test.cts | main automation Start routes journals to the journal controller before coding detection | Retired | Assert journal auto completion cannot start. |
| select-answer-run.test.cts | Shift+3 selects the verified answer and stops before Submit is awaited or clicked | Missing replacement coverage | Assert shortcut makes no page selection or submission. |
| select-answer-run.test.cts | Shift+4 still solves and submits the same question | Retired | Assert shortcut never submits. |
| select-answer-run.test.cts | a normal run keeps advancing exactly as before | Retired | Assert no automatic advancement. |
| single-question-shortcut.test.cts | Shift+4 starts one one-question run and swallows the key | Retired | Assert no assessment run starts. |
| single-question-shortcut.test.cts | Shift+3 starts a select-only run: oneShot with selectOnly and total 1 | Retired | Assert no selection run starts. |
| single-question-shortcut.test.cts | Shift+3 and Shift+4 trigger different runs and never each other | Retired | Assert both are inert for assessment actions. |
| single-question-shortcut.test.cts | a key that types the rupee glyph with Shift also triggers the run | Retired | Assert normal typing remains available. |
| single-question-shortcut.test.cts | Radio or checkbox focus still allows Shift+4 | Retired | Assert no automated answer with focused choice. |
| single-question-shortcut.test.cts | An active automation run is reported and never restarted | Outdated expectation | Assert legacy run is stopped and cannot resume. |
| single-question-shortcut.test.cts | Pages without a readable question only show a notice | Outdated expectation | Assert learning panel remains available. |
| single-question-shortcut.test.cts | Unauthorized targets never start a run | Missing replacement coverage | Test site grant denial and revoked access directly. |
| single-question-shortcut.test.cts | A starter failure surfaces as an ERROR state instead of an unhandled rejection | Outdated expectation | Test scan failure reporting, without a run. |
| submitted-practice.test.cts | runner handles already answered | Retired | Assert no run on submitted practice. |
| submitted-practice.test.cts | runner handles verified answer | Retired | Assert no run on submitted practice. |
| submitted-practice.test.cts | runner handles unverified answer | Retired | Assert no run on submitted practice. |
| submitted-practice.test.cts | a failed question in a ten-question run defers once and the run continues | Retired | Assert no batch assessment run. |
| submitted-practice.test.cts | a failed question in a ten-question run waits for manual advance and the run continues | Retired | Assert no batch assessment run. |
| version-dashboard.test.cts | starting on Home returns an instruction without selecting or submitting feedback | Missing replacement coverage | Retain Home safety assertion using Text Scan instead of retired Start. |

No failed assertion in this run demonstrated an unintended visual change, because the suite did not perform browser rendering. Browser acceptance and visual comparisons remain mandatory.
