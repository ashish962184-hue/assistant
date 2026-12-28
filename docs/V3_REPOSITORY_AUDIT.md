# Browser Assistant 3.0 repository audit (M0)

Date: 2026-12-18. This is an audit of the current, uncommitted workspace, not a production approval.

## Starting state

- `main` at `b7b42d6`, version 2.9.38. The workspace already has 35 changed or untracked paths. Those changes predate this audit and must be preserved and reviewed before any release branch is staged.
- The Manifest V3 extension loads eight scripts and a stylesheet on `<all_urls>`. Its service worker handles API calls, screenshots, tab interaction, and updates. `content.ts` owns the floating panel and scanning. The background script also injects the panel into open HTTP tabs.
- FastAPI is primarily implemented in `server/main.py` with `/solve`, `/solve-vision`, history, automation history, health and practice routes. It uses SQLite for scan and automation records. Model calls use Groq and Ollama. The frontend stores backend URL and token in Chrome local storage.
- TypeScript builds with `tsc`; Node tests cover many page and automation fixtures. Python unittest tests and scripts cover backend behavior. Existing architecture, API, setup, audit, and release docs are present.

## Component disposition

| Component | Decision | Reason |
| --- | --- | --- |
| Floating panel and theme | Preserve and improve | User requires its current visual identity; responsiveness and settings need work. |
| TypeScript build and regression fixtures | Preserve and extend | Useful deterministic baseline. |
| FastAPI endpoints and SQLite history | Refactor | Existing clients depend on them, but `main.py` combines transport, reasoning, storage, and provider logic. |
| Groq and Ollama integrations | Refactor | Reusable SDK calls, but fixed model choices and key rotation are not the requested provider registry. |
| Broad content injection and automation | Replace with permission gated access | Current manifest and injection scope exceed the requested trusted site capabilities. |
| Auto answer and submission flows | Remove or constrain for graded contexts | Existing educational automation conflicts with the requested educational safeguard. |
| Update and packaging workflow | Preserve and validate | Existing version sync, archives, CI and release process apply to 3.0. |

## Critical gaps and risks

1. **Website access:** `<all_urls>` appears in both content matches and host permissions. The background script attaches panels across open HTTP tabs. A trusted website list with per capability grants is not implemented. This blocks the requested privacy and authorization gate.
2. **Backend authentication:** `server/local_security.py` only requires `ASSISTANT_API_TOKEN` when it is configured. Local origins are accepted by hostname, and the extension origin check accepts any syntactically valid extension ID. Hosted and local threat models need separate tests and secure defaults.
3. **Credential management:** Groq keys are read from environment variables, including up to ten numbered keys used for rate limit rotation. Credential masking exists in one logger, but a full secret storage and redaction audit is needed. Quota handling must respect provider limits and must not imply that multiple keys authorize extra usage.
4. **Provider and routing:** Gemini is absent. Groq and Ollama use configured models and fallback chains, not discovery and capability based routing. Free tier status and zero paid inference cannot be proven from current code.
5. **Architecture and task safety:** No central orchestrator, structured general task plan, independent action policy, persistent recovery scheduler, or global emergency controller was identified. Existing automation is specialized and cannot be relabeled as general supervised execution.
6. **Research and context:** No separate cited background research gateway, approved multi tab context broker, or attached file retrieval path was identified. Browser context is page centered.
7. **Secure execution:** No isolated untrusted code runtime was identified. Generated code execution must remain disabled unless a real sandbox and its tests are implemented.
8. **Validation:** Browser QA, three provider integration, offline behavior, security scenarios, recovery, load, and 95/100 quality scoring have not been demonstrated. Passing unit fixtures alone cannot satisfy acceptance.

## Migration strategy

Keep 2.9.38 labeled as the current version until the full 3.0 gate passes. First reconcile the preexisting work on a branch. Add an independently enforced authorization layer and narrow extension access, then split transport, providers, context, task state and security behind typed contracts. Integrate Gemini, Groq and Ollama with explicit free or local authorization and measured capability discovery. Add user approved context, research and supervised tasks in stages, preserving the panel. Validate each milestone with deterministic tests, browser fixtures, live provider checks only when authorized credentials are available, and measured benchmarks. Release only after all mandatory gates and the repository release workflow pass.

## Baseline verification

- `python scripts/check_repo.py`: passed manifest references, versions, JS/Python syntax and documentation links.
- System Python 3.14 unittest discovery: failed to import 11 modules because dependencies such as FastAPI, Pydantic and Uvicorn are not installed in that interpreter. This is an environment result, not a code test failure.
- `npm test`: 286 tests passed, zero failed.
- Virtual environment `test_clean.py`: 36 assertions passed, zero failed.
- Virtual environment unittest discovery: 139 tests passed, zero failed. These are primarily controlled fixtures and mocks; they do not prove live provider integration or browser acceptance.

## M0 checkpoint

Audit performed; production acceptance **blocked**. No version bump, release, or claims of 3.0 completion. Next implementation task: establish a safe release branch from the current dirty tree, then implement and test the authorization boundary before adding new provider or task capabilities.

## Post-M0 checkpoint, 2026-12-18

- Created branch `codex/browser-assistant-v3` while preserving the original modified and untracked paths. The original workspace changes span extension automation, vision, UI, backend validation, release metadata and setup scripts. No original file was reset or staged. The diff inventory found no tracked `.env`, database, key or secret file; this does not prove that the local untracked environment contains no secrets.
- Hardened `server/local_security.py`: protected routes now fail closed when no backend token is configured, and only explicitly listed extension IDs receive cross-origin access. Local development origins remain explicit. Added matching backend tests and updated the isolated smoke fixture to provide a synthetic token.
- This is a security foundation change, **not M1 acceptance**. The extension still has broad website access and existing educational automation. Provider architecture and Gemini remain pending. The 3.0 production version remains blocked.
- After the authentication change: 12 focused local API tests passed; the isolated smoke test passed with mocked providers; the full backend suite passed 140 tests; `scripts/check_repo.py` passed. Live provider integration was not run.

## M1 acceptance status

| Criterion | Status | Evidence or blocker |
| --- | --- | --- |
| Preexisting changes reviewed and preserved | Partial | Diff inventory and integration areas inspected; original changes preserved, but line by line review of every change is incomplete. |
| Safe development checkpoint | Partial | Feature branch and audit record exist; mixed preexisting work prevents a clean checkpoint commit without separating it. |
| Modular backend foundation | Pending | `main.py` remains monolithic. |
| Trusted website permissions and narrow access | Pending | Manifest still grants and injects on all URLs. |
| Backend authentication | Partial | Missing token fails closed and extension origins require enrollment; hosted transport and session protection remain unverified. |
| Independent action authorization | Pending | Existing extension automation policy does not supply requested capability grants. |
| Incompatible assessment automation removed | Pending | Auto completion and submission remain in the extension. |
| Emergency controller foundation | Pending | No global controller implemented. |
| Security regression tests | Partial | New auth tests pass; other specified security categories remain untested. |
| Existing functionality | Partial | Backend suite and mocked smoke pass; browser QA not run. |
| Development checkpoint | Passed | This document records tested status and blockers. |

**M1 verdict: failed.** M2 provider implementation and the 3.0 release gate cannot be marked complete from this checkpoint.

## M1 continuation, 2026-12-18

The extension manifest now omits automatic content scripts and broad required host access. The popup offers website-specific grants for page reading, screenshots and cloud processing. Chrome optional host permission and local capability storage must both be present for protected background messages; revocation removes the host grant and reloads open tabs from that origin. The popup also persists an emergency suspension flag and broadcasts a stop message to open tabs. `siteGranted` denies browser access while suspended. Background access to legacy assessment actions is denied, and the main panel's automatic assessment entry points now refuse to run. The visible QA panel explains the retirement. Existing automation implementation remains in the source and requires removal and focused regression replacement.

Modified or added in this continuation: `extension/manifest.json`, `extension/src/site-permissions.ts`, `extension/src/background.ts`, `extension/src/detached-panel-background.ts`, `extension/src/content.ts`, `extension/src/popup.ts`, `extension/popup.html`, `extension/site-permissions.test.cts`, package metadata, package and repository check scripts, and existing test harnesses that load the service worker.

Measured checks after the permission change: `npm run build` passed; three focused site permission tests passed; `scripts/check_repo.py` passed; release input validation passed without creating an archive. Full `npm test` after retiring assessment entry points: 289 tests, 255 passed, 34 failed. Most failed assertions explicitly expect the old auto completion behavior; three still exercise IDE automation and need replacement with deny cases. These are **real regression failures** until the suite is updated and rerun. The Python suite from the previous checkpoint passed 140 tests; it has not been rerun after these extension-only changes. Browser end-to-end checks have not been run.

Security limitations: capability enforcement is strongest at background message boundaries; the old content script still contains specialized direct DOM automation code, although the user entry points are disabled. The emergency controller does not yet cancel an in-flight backend request or preserve a general task checkpoint. The trusted-site UI currently exposes only read, screenshot and cloud grants; navigation, form and task grants intentionally remain unavailable. No M1 acceptance claim or 3.0 release is made.

Browser E2E attempt: `npm run test:browser` could not start either controlled Chromium fixture because the Playwright Chromium executable is absent from the sandbox path. No browser behavior was observed; this is an environment block, not a passing or failing product assertion.

Additional M1 implementation: the background now uses a centralized `authorizeBrowserMessage` function for content-originated messages. It denies unknown operations, requires page-reading plus the requested capability, and rejects legacy assessment mutations regardless of grants. Text and vision scans ask the background for current authorization before extracting page context. Backend emergency suspension is persisted in SQLite, blocks new protected requests, and is controlled by authenticated stop and resume routes. The popup can suspend both extension and backend, and separately confirm deletion of selected scan or automation records through a typed backend route. A backend request already sent to a provider is not cancelled by this foundation. Fourteen focused API tests and TypeScript typecheck passed after these changes; the full Node suite and browser QA remain outstanding for this revision.

Latest verification: 142 backend unittest tests passed; isolated backend smoke passed with mocked providers; build and three site permission tests passed; repository checker passed. The complete Node rerun had 289 tests, 258 passed, 31 failed. The remaining failures are concentrated in tests expecting retired assessment automation. M1 remains blocked by those regressions, incomplete task cancellation, incomplete modular orchestration, and unavailable browser QA.
