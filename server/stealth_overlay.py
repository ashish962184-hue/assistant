"""Native Windows Stealth Overlay for Browser Assistant.

Mirrors the full Browser Assistant panel (AUTO / MCQ / MATH / CODE / QA CONTROL,
Scan Text, Scan Vision, Screen Capture, and QA Automation) inside a native Windows
overlay protected by:
- WDA_EXCLUDEFROMCAPTURE: invisible in Windows Snipping Tool, OBS, Zoom, Meet, Teams.
- WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW: never steals focus from Chrome and stays out of Alt+Tab/taskbar.
- Global Windows hotkeys: Ctrl+Alt+S Capture, Ctrl+Alt+H Hide/Show, Ctrl+Alt+C Copy Code.
"""

from __future__ import annotations

import base64
import ctypes
from ctypes import wintypes
import io
import json
import os
import sys
import threading
import tkinter as tk
from tkinter import scrolledtext
import urllib.error
import urllib.request

from PIL import ImageGrab

WDA_EXCLUDEFROMCAPTURE = 0x00000011
GWL_EXSTYLE = -20
WS_EX_TOOLWINDOW = 0x00000080
WS_EX_NOACTIVATE = 0x08000000

MOD_ALT = 0x0001
MOD_CONTROL = 0x0002
MOD_NOREPEAT = 0x4000
WM_HOTKEY = 0x0312

HOTKEY_CAPTURE = 1     # Ctrl+Alt+S
HOTKEY_TOGGLE = 2      # Ctrl+; (2 keys, no Alt)
HOTKEY_COPY = 3        # Ctrl+Alt+C
HOTKEY_SCAN_TEXT = 4   # Ctrl+Alt+T
HOTKEY_SCAN_VISION = 5 # Ctrl+Alt+V
HOTKEY_QA_SOLVE = 6    # Ctrl+Alt+4
HOTKEY_QA_SELECT = 7   # Ctrl+Alt+3
HOTKEY_QA_AUTO = 8     # Ctrl+\ (2 keys, no Alt)
HOTKEY_QA_STOP = 9     # Ctrl+] (2 keys, no Alt)
HOTKEY_SPEED = 10      # Ctrl+Space
HOTKEY_TYPE_APP = 11   # Ctrl+Alt+W
HOTKEY_AUTO_SOLVE_TYPE = 12  # Ctrl+Alt+D
VK_SPACE = 0x20
VK_SEMICOLON = 0xBA
VK_BACKSLASH = 0xDC
VK_RBRACKET = 0xDD

INPUT_KEYBOARD = 1
KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004
VK_RETURN = 0x0D


class _KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", wintypes.WORD),
        ("wScan", wintypes.WORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class _INPUT_UNION(ctypes.Union):
    _fields_ = [("ki", _KEYBDINPUT), ("padding", ctypes.c_byte * 32)]


class _INPUT(ctypes.Structure):
    _fields_ = [("type", wintypes.DWORD), ("union", _INPUT_UNION)]


def send_unicode_char(ch: str) -> None:
    """Send a single character to whichever app currently has keyboard focus on Windows."""
    if sys.platform != "win32":
        return
    import time
    user32 = ctypes.windll.user32
    if ch == "\n":
        down = _INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=_KEYBDINPUT(wVk=VK_RETURN, wScan=0, dwFlags=0)))
        up = _INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=_KEYBDINPUT(wVk=VK_RETURN, wScan=0, dwFlags=KEYEVENTF_KEYUP)))
    else:
        code = ord(ch)
        down = _INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=_KEYBDINPUT(wVk=0, wScan=code, dwFlags=KEYEVENTF_UNICODE)))
        up = _INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=_KEYBDINPUT(wVk=0, wScan=code, dwFlags=KEYEVENTF_UNICODE | KEYEVENTF_KEYUP)))
    user32.SendInput(1, ctypes.byref(down), ctypes.sizeof(_INPUT))
    time.sleep(0.008)
    user32.SendInput(1, ctypes.byref(up), ctypes.sizeof(_INPUT))


def wait_for_modifiers_release(timeout_sec: float = 2.0) -> None:
    """Wait until Ctrl/Alt are released so SendInput never sends Ctrl+Alt+<char>."""
    if sys.platform != "win32":
        return
    import time
    user32 = ctypes.windll.user32
    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        ctrl_down = (user32.GetAsyncKeyState(0x11) & 0x8000) != 0
        alt_down = (user32.GetAsyncKeyState(0x12) & 0x8000) != 0
        if not ctrl_down and not alt_down:
            return
        time.sleep(0.03)


def _get_hwnd(window: tk.Tk) -> int:
    window.update_idletasks()
    return int(ctypes.windll.user32.GetParent(window.winfo_id()) or window.winfo_id())


def apply_capture_exclusion(window: tk.Tk) -> bool:
    """Apply WDA_EXCLUDEFROMCAPTURE on Windows 10 2004+ / Windows 11."""
    if sys.platform != "win32":
        return False
    try:
        hwnd = _get_hwnd(window)
        return bool(ctypes.windll.user32.SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE))
    except Exception:
        return False


def apply_no_activate_style(window: tk.Tk) -> bool:
    """Prevent clicking the overlay from stealing focus from Chrome, and hide from Alt+Tab."""
    if sys.platform != "win32":
        return False
    try:
        hwnd = _get_hwnd(window)
        user32 = ctypes.windll.user32
        ex_style = user32.GetWindowLongW(hwnd, GWL_EXSTYLE)
        new_style = ex_style | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW
        user32.SetWindowLongW(hwnd, GWL_EXSTYLE, new_style)
        return bool((user32.GetWindowLongW(hwnd, GWL_EXSTYLE) & WS_EX_NOACTIVATE) == WS_EX_NOACTIVATE)
    except Exception:
        return False


class StealthOverlayApp:
    def __init__(self, server_url: str = "http://127.0.0.1:8000", api_token: str = "", start_hidden: bool = False):
        self.server_url = server_url.rstrip("/")
        self.api_token = api_token
        self.last_code = ""
        self.busy = False
        self.overlay_visible = not start_hidden
        self.selected_tab = "auto"   # auto | mcq | aptitude | code | qa
        self.selected_mode = "auto"  # auto | mcq | aptitude | code
        self.last_updated_at = 0.0
        self.typing_stop = threading.Event()
        self.typing_active = False
        self.current_files: list[dict] = []
        self.file_buttons: list[tk.Button] = []

        self.root = tk.Tk()
        self.root.title("Notes")
        self.root.overrideredirect(True)
        screen_w = self.root.winfo_screenwidth()
        x_pos = max(20, screen_w - 430)
        self.root.geometry(f"410x560+{x_pos}+20")
        self.root.pack_propagate(False)
        self.root.configure(bg="#ffffff", highlightthickness=1, highlightbackground="#cbd5e1")
        self.root.attributes("-topmost", True)
        self.root.attributes("-alpha", 0.86)
        self.root.bind("<Enter>", lambda _e: self.root.attributes("-alpha", 0.97))
        self.root.bind("<Leave>", lambda _e: self.root.attributes("-alpha", 0.86))

        self.capture_hidden = apply_capture_exclusion(self.root)
        self.no_activate = apply_no_activate_style(self.root)

        self._build_ui()
        if start_hidden:
            self.root.withdraw()
        self._start_global_hotkeys()
        self._poll_state()

    def _headers(self) -> dict[str, str]:
        headers = {"Content-Type": "application/json"}
        if self.api_token:
            headers["X-API-Token"] = self.api_token
            headers["X-Assistant-Token"] = self.api_token
        return headers

    def _build_ui(self) -> None:
        # Match Browser Assistant's frosted monochrome floating panel palette
        self.bg = "#ffffff"
        self.card = "#f3f5f8"
        self.pill = "#e2e8f0"
        self.fg = "#111315"
        self.muted = "#4b5259"
        self.accent = "#111315"
        self.active_bg = "#111315"

        header = tk.Frame(self.root, bg=self.bg, padx=12, pady=10)
        header.pack(fill="x")
        self._drag_offset = (0, 0)

        def start_drag(event: tk.Event) -> None:
            self._drag_offset = (event.x_root - self.root.winfo_x(), event.y_root - self.root.winfo_y())

        def on_drag(event: tk.Event) -> None:
            self.root.geometry(f"+{event.x_root - self._drag_offset[0]}+{event.y_root - self._drag_offset[1]}")

        header.bind("<ButtonPress-1>", start_drag)
        header.bind("<B1-Motion>", on_drag)

        mark = tk.Label(
            header, text="BA", bg=self.card, fg=self.fg,
            font=("Segoe UI", 8, "bold"), padx=6, pady=3,
            highlightthickness=1, highlightbackground="#cbd5e1",
        )
        mark.pack(side="left", padx=(0, 8))
        mark.bind("<ButtonPress-1>", start_drag)
        mark.bind("<B1-Motion>", on_drag)

        title_lbl = tk.Label(header, text="Browser Assistant", bg=self.bg, fg=self.fg, font=("Segoe UI", 10, "bold"))
        title_lbl.pack(side="left")
        title_lbl.bind("<ButtonPress-1>", start_drag)
        title_lbl.bind("<B1-Motion>", on_drag)

        dot_color = "#15803d" if self.capture_hidden else self.muted
        tk.Label(header, text="●", bg=self.bg, fg=dot_color, font=("Segoe UI", 8)).pack(side="left", padx=(6, 0))

        tk.Button(
            header, text="×", command=self.toggle_visibility,
            bg=self.card, fg=self.fg, activeforeground=self.fg, activebackground=self.pill,
            relief="flat", padx=7, pady=2, font=("Segoe UI", 9, "bold"), bd=0,
            highlightthickness=1, highlightbackground="#cbd5e1",
        ).pack(side="right", padx=(6, 0))
        tk.Button(
            header, text="Copy", command=self.copy_code,
            bg=self.card, fg=self.fg, activebackground=self.pill, activeforeground=self.fg,
            relief="flat", padx=8, pady=2, font=("Segoe UI", 8, "bold"), bd=0,
            highlightthickness=1, highlightbackground="#cbd5e1",
        ).pack(side="right")

        # Mode switcher matching floating panel tabs
        tab_bar = tk.Frame(self.root, bg=self.card, padx=4, pady=4, highlightthickness=1, highlightbackground="#cbd5e1")
        tab_bar.pack(fill="x", padx=12, pady=(0, 6))
        self.tab_buttons: dict[str, tk.Button] = {}
        for key, label in [("auto", "AUTO"), ("mcq", "MCQ"), ("aptitude", "MATH"), ("code", "CODE"), ("qa", "QA CONTROL")]:
            btn = tk.Button(
                tab_bar, text=label, command=lambda k=key: self.select_tab(k),
                bg=self.card, fg=self.muted, activebackground=self.pill, activeforeground=self.fg,
                relief="flat", padx=5, pady=4, font=("Segoe UI", 8, "bold"), bd=0,
            )
            btn.pack(side="left", expand=True, fill="x", padx=1)
            self.tab_buttons[key] = btn

        # Scan Controls Frame
        self.scan_frame = tk.Frame(self.root, bg=self.bg, padx=12, pady=4)
        scan_btns = tk.Frame(self.scan_frame, bg=self.bg)
        scan_btns.pack(fill="x", pady=(0, 6))
        tk.Button(
            scan_btns, text="⚡ Scan (Text)", command=lambda: self.send_command("scan_text"),
            bg="#111315", fg="#ffffff", activebackground="#262a30", activeforeground="#ffffff",
            relief="flat", pady=6, font=("Segoe UI", 8, "bold"), bd=0,
        ).pack(side="left", expand=True, fill="x", padx=(0, 4))
        tk.Button(
            scan_btns, text="⌁ Scan (Vision)", command=lambda: self.send_command("scan_vision"),
            bg="#ffffff", fg=self.fg, activebackground=self.card, activeforeground=self.fg,
            relief="flat", pady=6, font=("Segoe UI", 8, "bold"), bd=0,
            highlightthickness=1, highlightbackground="#cbd5e1",
        ).pack(side="left", expand=True, fill="x", padx=(4, 0))

        prompt_frame = tk.Frame(self.scan_frame, bg=self.bg)
        prompt_frame.pack(fill="x")
        self.prompt_entry = tk.Entry(
            prompt_frame, bg=self.bg, fg=self.fg, insertbackground=self.fg,
            relief="flat", font=("Segoe UI", 9), bd=0,
            highlightthickness=1, highlightbackground="#cbd5e1",
        )
        self.prompt_entry.pack(side="left", fill="x", expand=True, ipady=5, padx=(0, 6))
        self.prompt_entry.insert(0, "Solve cleanly")
        self.prompt_entry.bind("<Return>", lambda _e: self.capture_and_solve())

        self.lang_var = tk.StringVar(value="Auto")
        self.lang_open = False
        self.lang_btn = tk.Button(
            prompt_frame, text="Auto ▾", command=self.toggle_lang_bar,
            bg=self.bg, fg=self.fg, activebackground=self.card, activeforeground=self.fg,
            relief="flat", padx=8, pady=4, font=("Segoe UI", 8, "bold"), bd=0,
            highlightthickness=1, highlightbackground="#cbd5e1",
        )
        self.lang_btn.pack(side="left", padx=(0, 6))

        self.capture_btn = tk.Button(
            prompt_frame, text="✂ Snip", command=self.capture_and_solve,
            bg=self.bg, fg=self.fg, activebackground=self.card, activeforeground=self.fg,
            relief="flat", padx=10, pady=4, font=("Segoe UI", 8, "bold"), bd=0,
            highlightthickness=1, highlightbackground="#cbd5e1",
        )
        self.capture_btn.pack(side="right")

        # Inline language picker inside self.root's HWND
        self.lang_bar = tk.Frame(self.scan_frame, bg=self.bg, pady=4)
        for lang_label in ("Auto", "Python", "C++", "Java", "JavaScript", "C", "C#", "Go", "Rust", "SQL"):
            tk.Button(
                self.lang_bar, text=lang_label, command=lambda l=lang_label: self.pick_language(l),
                bg=self.card, fg=self.fg, activebackground=self.active_bg, activeforeground="#ffffff",
                relief="flat", padx=5, pady=2, font=("Segoe UI", 7), bd=0,
            ).pack(side="left", padx=1)

        # QA Control Frame
        self.qa_frame = tk.Frame(self.root, bg=self.bg, padx=12, pady=6)
        self.qa_state_var = tk.StringVar(value="State: IDLE | Completed: 0")
        tk.Label(
            self.qa_frame, textvariable=self.qa_state_var, bg=self.card, fg=self.fg,
            anchor="w", padx=8, pady=6, font=("Segoe UI", 9, "bold"),
            highlightthickness=1, highlightbackground="#cbd5e1",
        ).pack(fill="x", pady=(0, 6))

        qa_row1 = tk.Frame(self.qa_frame, bg=self.bg)
        qa_row1.pack(fill="x", pady=(0, 4))
        tk.Button(
            qa_row1, text="▶ Start Automation", command=lambda: self.send_command("qa_start"),
            bg="#111315", fg="#ffffff", relief="flat", pady=5, font=("Segoe UI", 8, "bold"), bd=0,
        ).pack(side="left", expand=True, fill="x", padx=(0, 3))
        tk.Button(
            qa_row1, text="Pause / Resume", command=lambda: self.send_command("qa_pause"),
            bg=self.bg, fg=self.fg, relief="flat", pady=5, font=("Segoe UI", 8, "bold"), bd=0,
            highlightthickness=1, highlightbackground="#cbd5e1",
        ).pack(side="left", expand=True, fill="x", padx=3)
        tk.Button(
            qa_row1, text="■ Stop", command=lambda: self.send_command("qa_stop"),
            bg=self.bg, fg=self.fg, relief="flat", pady=5, font=("Segoe UI", 8, "bold"), bd=0,
            highlightthickness=1, highlightbackground="#cbd5e1",
        ).pack(side="left", expand=True, fill="x", padx=(3, 0))

        qa_row2 = tk.Frame(self.qa_frame, bg=self.bg)
        qa_row2.pack(fill="x", pady=(0, 6))
        tk.Button(
            qa_row2, text="✓ Solve this question (Shift+4)", command=lambda: self.send_command("qa_solve"),
            bg=self.card, fg=self.fg, relief="flat", pady=5, font=("Segoe UI", 8), bd=0,
        ).pack(side="left", expand=True, fill="x", padx=(0, 3))
        tk.Button(
            qa_row2, text="✓ Select only (Shift+3)", command=lambda: self.send_command("qa_select"),
            bg=self.card, fg=self.fg, relief="flat", pady=5, font=("Segoe UI", 8), bd=0,
        ).pack(side="left", expand=True, fill="x", padx=(3, 0))

        qa_row3 = tk.Frame(self.qa_frame, bg=self.bg)
        qa_row3.pack(fill="x", pady=(0, 6))
        tk.Button(
            qa_row3, text="⚡ Auto Solve & Type (Ctrl+Alt+D)", command=lambda: self.capture_and_solve(auto_type=True),
            bg="#111315", fg="#ffffff", relief="flat", pady=5, font=("Segoe UI", 8, "bold"), bd=0,
        ).pack(side="left", expand=True, fill="x", padx=(0, 3))
        tk.Button(
            qa_row3, text="⌨ Type Answer (Ctrl+Alt+W)", command=self.type_into_active_app,
            bg=self.bg, fg=self.fg, relief="flat", pady=5, font=("Segoe UI", 8, "bold"), bd=0,
            highlightthickness=1, highlightbackground="#cbd5e1",
        ).pack(side="left", expand=True, fill="x", padx=(3, 0))

        speed_row = tk.Frame(self.qa_frame, bg=self.bg)
        speed_row.pack(fill="x")
        tk.Label(speed_row, text="Speed:", bg=self.bg, fg=self.muted, font=("Segoe UI", 8, "bold")).pack(side="left", padx=(0, 6))
        self.speed_var = tk.StringVar(value="human")
        self.speed_buttons: dict[str, tk.Button] = {}
        for sp_key, sp_label in [("human", "Human (~55 WPM)"), ("present", "Present"), ("instant", "Instant")]:
            sbtn = tk.Button(
                speed_row, text=sp_label, command=lambda s=sp_key: self.set_speed(s),
                bg=self.active_bg if sp_key == "human" else self.card,
                fg="#ffffff" if sp_key == "human" else self.muted,
                relief="flat", padx=6, pady=3, font=("Segoe UI", 7, "bold"), bd=0,
            )
            sbtn.pack(side="left", expand=True, fill="x", padx=2)
            self.speed_buttons[sp_key] = sbtn

        self.status_var = tk.StringVar(
            value="Ctrl+; Hide/Show · Ctrl+\\ Auto · Ctrl+] Stop · Ctrl+Space Human | Ctrl+Alt: S/T/V/W/C"
        )
        tk.Label(
            self.root, textvariable=self.status_var, bg=self.bg, fg=self.muted,
            anchor="w", padx=12, pady=2, font=("Segoe UI", 8),
        ).pack(fill="x")

        bottom_bar = tk.Frame(self.root, bg=self.bg)
        bottom_bar.pack(side="bottom", fill="x", padx=12, pady=(0, 6))
        tk.Label(
            bottom_bar, text="Drag header to move · Drag corner ◢ to resize",
            bg=self.bg, fg=self.muted, font=("Segoe UI", 7),
        ).pack(side="left")
        grip = tk.Label(
            bottom_bar, text="◢", bg=self.bg, fg=self.muted,
            cursor="size_nw_se", font=("Segoe UI", 11), padx=4, pady=2,
        )
        grip.pack(side="right")

        def start_resize(event: tk.Event) -> None:
            self._resize_origin = (
                event.x_root, event.y_root,
                self.root.winfo_width(), self.root.winfo_height(),
                self.root.winfo_x(), self.root.winfo_y(),
            )

        def on_resize(event: tk.Event) -> None:
            ox, oy, ow, oh, wx, wy = self._resize_origin
            nw = max(320, ow + (event.x_root - ox))
            nh = max(280, oh + (event.y_root - oy))
            self.root.geometry(f"{nw}x{nh}+{wx}+{wy}")

        grip.bind("<ButtonPress-1>", start_resize)
        grip.bind("<B1-Motion>", on_resize)

        self.output = scrolledtext.ScrolledText(
            self.root, wrap="word", bg=self.card, fg=self.fg, insertbackground=self.fg,
            relief="flat", padx=10, pady=10, font=("Consolas", 10),
        )
        self.output.pack(fill="both", expand=True, padx=12, pady=(4, 4))

        # Dynamic per-file pill bar (shown when backend/web solution spans multiple files)
        self.files_bar = tk.Frame(self.root, bg=self.bg, padx=12, pady=2)

        self.select_tab("auto")

    def select_tab(self, tab: str) -> None:
        self.selected_tab = tab
        if tab != "qa":
            self.selected_mode = tab
        for key, btn in self.tab_buttons.items():
            active = key == tab
            btn.configure(bg=self.bg if active else self.card, fg=self.fg if active else self.muted)
        self.scan_frame.pack_forget()
        self.qa_frame.pack_forget()
        if tab == "qa":
            self.qa_frame.pack(fill="x", before=self.output)
        else:
            self.scan_frame.pack(fill="x", before=self.output)

    def toggle_lang_bar(self) -> None:
        self.lang_open = not self.lang_open
        if self.lang_open:
            self.lang_bar.pack(fill="x")
        else:
            self.lang_bar.pack_forget()

    def pick_language(self, label: str) -> None:
        self.lang_var.set(label)
        self.lang_btn.configure(text=f"{label} ▾")
        self.lang_open = False
        self.lang_bar.pack_forget()

    def _selected_language(self) -> str | None:
        mapping = {
            "Auto": None, "Python": "python", "C++": "cpp", "Java": "java",
            "JavaScript": "javascript", "C": "c", "C#": "csharp", "Go": "go", "Rust": "rust", "SQL": "sql",
        }
        return mapping.get(self.lang_var.get())

    def set_human_speed(self) -> None:
        self.set_speed("human")
        self.status_var.set("Speed: Human (~55 WPM)")

    def set_speed(self, speed: str) -> None:
        self.speed_var.set(speed)
        for key, btn in self.speed_buttons.items():
            active = key == speed
            btn.configure(bg=self.active_bg if active else self.card, fg="#ffffff" if active else self.muted)
        self.send_command("qa_speed", speed=speed)

    def send_command(self, command: str, reveal: bool = False, speed: str | None = None) -> None:
        if command == "qa_stop":
            self.typing_stop.set()
        if reveal and not self.overlay_visible:
            self.toggle_visibility()
        self.status_var.set(f"Sending {command} ({self.selected_mode.upper()})...")
        lang = self._selected_language()
        baseline_ts = self.last_updated_at

        def worker() -> None:
            try:
                body = json.dumps({"command": command, "mode": self.selected_mode, "language": lang, "speed": speed}).encode("utf-8")
                req = urllib.request.Request(
                    f"{self.server_url}/overlay/command", data=body, headers=self._headers(), method="POST"
                )
                with urllib.request.urlopen(req, timeout=5) as resp:
                    resp.read()
                if command in ("scan_text", "scan_vision"):
                    threading.Timer(
                        1.8,
                        lambda: self.root.after(0, lambda: self._fallback_screen_if_no_chrome(baseline_ts)),
                    ).start()
            except Exception as exc:
                self.root.after(0, lambda: self.status_var.set(f"Command failed: {exc}"))

        threading.Thread(target=worker, daemon=True).start()

    def _fallback_screen_if_no_chrome(self, baseline_ts: float) -> None:
        if self.last_updated_at == baseline_ts and not self.busy:
            self.status_var.set(f"No Chrome tab reply — solving {self.selected_mode.upper()} from screen...")
            self.capture_and_solve()

    def type_into_active_app(self) -> None:
        text = (self.last_code or self.output.get("1.0", "end-1c")).strip()
        if not text or self.typing_active:
            return
        self.typing_stop.clear()
        self.typing_active = True
        speed = self.speed_var.get()
        self.status_var.set(f"Typing into active app ({speed})... Ctrl+Alt+X to stop")

        def worker() -> None:
            import time
            try:
                wait_for_modifiers_release()
                time.sleep(0.1)
                for idx, ch in enumerate(text):
                    if self.typing_stop.is_set():
                        break
                    if ch == "\r":
                        continue
                    send_unicode_char(ch)
                    if speed == "human":
                        delay = 0.34 + (((idx * 53) % 120) / 1000.0) + (0.2 if ch == "\n" else 0.0)
                        time.sleep(delay)
                    elif speed == "present":
                        time.sleep(0.015)
            finally:
                self.typing_active = False
                self.root.after(0, lambda: self.status_var.set("Typing stopped." if self.typing_stop.is_set() else "Done typing."))

        threading.Thread(target=worker, daemon=True).start()

    def _poll_state(self) -> None:
        def worker() -> None:
            try:
                req = urllib.request.Request(f"{self.server_url}/overlay/state", headers=self._headers(), method="GET")
                with urllib.request.urlopen(req, timeout=2) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                self.root.after(0, lambda: self._apply_remote_state(data))
            except Exception:
                pass

        threading.Thread(target=worker, daemon=True).start()
        self.root.after(750, self._poll_state)

    def _apply_remote_state(self, data: dict) -> None:
        qa = data.get("qa") or {}
        qa_line = f"State: {qa.get('state', 'IDLE')} | Completed: {qa.get('completed', 0)}"
        if qa.get("error"):
            qa_line += f" | {qa['error']}"
        self.qa_state_var.set(qa_line)

        updated_at = float(data.get("updated_at") or 0.0)
        if updated_at <= self.last_updated_at:
            return
        self.last_updated_at = updated_at

        if data.get("error"):
            self._render_error(data["error"])
            return

        results = data.get("results") or []
        if results:
            blocks = []
            first_code = ""
            for item in results:
                if item.get("type") == "code":
                    code = (item.get("code") or item.get("answer") or "").strip()
                    if not first_code and code:
                        first_code = code
                    lang_label = (item.get("language") or "code").upper()
                    comp = " | ".join(filter(None, [item.get("time_complexity"), item.get("space_complexity")]))
                    header = f"[{lang_label}]" + (f"  ({comp})" if comp else "")
                    blocks.append(f"{header}\n\n{code}")
                else:
                    a = (item.get("answer") or "").strip()
                    blocks.append(f"Answer:\n{a}")
            if first_code:
                self.last_code = first_code
            self.output.delete("1.0", "end")
            self.output.insert("1.0", "\n\n---\n\n".join(blocks))
            self.status_var.set("Ready.")

    def _start_global_hotkeys(self) -> None:
        if sys.platform != "win32":
            return

        def loop() -> None:
            user32 = ctypes.windll.user32
            mods = MOD_CONTROL | MOD_ALT | MOD_NOREPEAT
            mods_ctrl = MOD_CONTROL | MOD_NOREPEAT
            user32.RegisterHotKey(None, HOTKEY_CAPTURE, mods, ord("S"))
            user32.RegisterHotKey(None, HOTKEY_TOGGLE, mods_ctrl, VK_SEMICOLON)
            user32.RegisterHotKey(None, HOTKEY_COPY, mods, ord("C"))
            user32.RegisterHotKey(None, HOTKEY_SCAN_TEXT, mods, ord("T"))
            user32.RegisterHotKey(None, HOTKEY_SCAN_VISION, mods, ord("V"))
            user32.RegisterHotKey(None, HOTKEY_QA_SOLVE, mods, ord("4"))
            user32.RegisterHotKey(None, HOTKEY_QA_SELECT, mods, ord("3"))
            user32.RegisterHotKey(None, HOTKEY_QA_AUTO, mods_ctrl, VK_BACKSLASH)
            user32.RegisterHotKey(None, HOTKEY_QA_STOP, mods_ctrl, VK_RBRACKET)
            user32.RegisterHotKey(None, HOTKEY_TYPE_APP, mods, ord("W"))
            user32.RegisterHotKey(None, HOTKEY_AUTO_SOLVE_TYPE, mods, ord("D"))
            user32.RegisterHotKey(None, HOTKEY_SPEED, mods_ctrl, VK_SPACE)
            msg = wintypes.MSG()
            try:
                while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) != 0:
                    if msg.message == WM_HOTKEY:
                        hotkey_id = msg.wParam
                        if hotkey_id == HOTKEY_CAPTURE:
                            self.root.after(0, self.capture_and_solve)
                        elif hotkey_id == HOTKEY_TOGGLE:
                            self.root.after(0, self.toggle_visibility)
                        elif hotkey_id == HOTKEY_COPY:
                            self.root.after(0, self.copy_code)
                        elif hotkey_id == HOTKEY_SCAN_TEXT:
                            self.root.after(0, lambda: self.send_command("scan_text", reveal=True))
                        elif hotkey_id == HOTKEY_SCAN_VISION:
                            self.root.after(0, lambda: self.send_command("scan_vision", reveal=True))
                        elif hotkey_id == HOTKEY_QA_SOLVE:
                            self.root.after(0, lambda: self.send_command("qa_solve"))
                        elif hotkey_id == HOTKEY_QA_SELECT:
                            self.root.after(0, lambda: self.send_command("qa_select"))
                        elif hotkey_id == HOTKEY_QA_AUTO:
                            self.root.after(0, lambda: self.send_command("qa_start" if "IDLE" in self.qa_state_var.get() or "COMPLETED" in self.qa_state_var.get() or "STOPPED" in self.qa_state_var.get() else "qa_pause"))
                        elif hotkey_id == HOTKEY_QA_STOP:
                            self.root.after(0, lambda: self.send_command("qa_stop"))
                        elif hotkey_id == HOTKEY_TYPE_APP:
                            self.root.after(0, self.type_into_active_app)
                        elif hotkey_id == HOTKEY_AUTO_SOLVE_TYPE:
                            self.root.after(0, lambda: self.capture_and_solve(auto_type=True))
                        elif hotkey_id == HOTKEY_SPEED:
                            self.root.after(0, self.set_human_speed)
            finally:
                for hid in (
                    HOTKEY_CAPTURE, HOTKEY_TOGGLE, HOTKEY_COPY, HOTKEY_SCAN_TEXT,
                    HOTKEY_SCAN_VISION, HOTKEY_QA_SOLVE, HOTKEY_QA_SELECT,
                    HOTKEY_QA_AUTO, HOTKEY_QA_STOP, HOTKEY_TYPE_APP, HOTKEY_AUTO_SOLVE_TYPE, HOTKEY_SPEED,
                ):
                    user32.UnregisterHotKey(None, hid)

        threading.Thread(target=loop, daemon=True).start()

    def toggle_visibility(self) -> None:
        self.overlay_visible = not self.overlay_visible
        if self.overlay_visible:
            self.root.deiconify()
            self.root.attributes("-topmost", True)
            self.capture_hidden = apply_capture_exclusion(self.root)
            self.no_activate = apply_no_activate_style(self.root)
        else:
            self.root.withdraw()

    def copy_code(self) -> None:
        text = self.last_code or self.output.get("1.0", "end-1c")
        if not text.strip():
            return
        self.root.clipboard_clear()
        self.root.clipboard_append(text)
        self.status_var.set("Copied to clipboard.")

    def capture_and_solve(self, auto_type: bool = False) -> None:
        if self.busy:
            return
        if not self.overlay_visible:
            self.toggle_visibility()
        self.busy = True
        self.capture_btn.config(state="disabled")
        self.status_var.set("Analyzing screen..." if not auto_type else "Auto Solve & Type: analyzing screen...")
        prompt = self.prompt_entry.get().strip()
        lang = self._selected_language()

        def worker() -> None:
            try:
                img = ImageGrab.grab(all_screens=False)
                buf = io.BytesIO()
                img.save(buf, format="PNG")
                data_url = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
                payload_req = {
                    "image": data_url,
                    "prompt": "" if prompt == "Solve cleanly" else prompt,
                    "url": "desktop://overlay",
                    "mode": self.selected_mode,
                }
                if lang:
                    payload_req["language"] = lang
                body = json.dumps(payload_req).encode("utf-8")
                req = urllib.request.Request(f"{self.server_url}/solve-capture", data=body, headers=self._headers(), method="POST")
                with urllib.request.urlopen(req, timeout=180) as resp:
                    payload = json.loads(resp.read().decode("utf-8"))
                self.root.after(0, lambda: self._render_result(payload, auto_type=auto_type))
            except urllib.error.HTTPError as exc:
                detail = exc.read().decode("utf-8", errors="replace")
                self.root.after(0, lambda: self._render_error(f"HTTP {exc.code}: {detail}"))
            except Exception as exc:
                self.root.after(0, lambda: self._render_error(str(exc)))

        threading.Thread(target=worker, daemon=True).start()

    def _render_file_pills(self, files: list[dict], approach: str = "") -> None:
        for btn in self.file_buttons:
            btn.destroy()
        self.file_buttons.clear()
        self.current_files = files
        if len(files) > 1:
            self.files_bar.pack(fill="x", before=self.output)
            for idx, f in enumerate(files):
                fname = f.get("filename") or f"File {idx + 1}"
                btn = tk.Button(
                    self.files_bar, text=fname,
                    command=lambda i=idx, a=approach: self._select_file(i, a),
                    bg=self.bg, fg=self.fg, relief="flat", padx=8, pady=3,
                    font=("Segoe UI", 8, "bold"), bd=0,
                    highlightthickness=1, highlightbackground="#cbd5e1",
                )
                btn.pack(side="left", padx=(0, 4))
                self.file_buttons.append(btn)
        else:
            self.files_bar.pack_forget()

    def _select_file(self, index: int, approach: str = "") -> None:
        if index < 0 or index >= len(self.current_files):
            return
        for i, btn in enumerate(self.file_buttons):
            active = i == index
            btn.configure(bg="#111315" if active else self.bg, fg="#ffffff" if active else self.fg)
        entry = self.current_files[index]
        code = (entry.get("code") or "").strip()
        fname = entry.get("filename") or "file"
        lang_label = (entry.get("language") or "code").upper()
        self.last_code = code
        parts = []
        if approach:
            parts.append(f"Fix / Approach: {approach}")
        parts.append(f"File: {fname}  [{lang_label}]\n\n{code}")
        self.output.delete("1.0", "end")
        self.output.insert("1.0", "\n\n".join(parts))

    def _render_result(self, payload: dict, auto_type: bool = False) -> None:
        self.busy = False
        self.capture_btn.config(state="normal")
        raw_files = payload.get("files") or []
        approach = (payload.get("approach") or "").strip()
        if isinstance(raw_files, list) and raw_files:
            self._render_file_pills(raw_files, approach=approach)
            self._select_file(0, approach=approach)
            self.status_var.set(f"Ready ({len(raw_files)} files separated).")
            if auto_type and self.last_code:
                self.type_into_active_app()
            return
        self._render_file_pills([])
        self.last_code = (payload.get("code") or "").strip()
        parts = []
        if self.last_code:
            lang_label = (payload.get("language") or "code").upper()
            comp = " | ".join(filter(None, [payload.get("time_complexity"), payload.get("space_complexity")]))
            header = f"[{lang_label}]" + (f"  ({comp})" if comp else "")
            if approach:
                parts.append(f"Fix / Approach: {approach}")
            parts.append(f"{header}\n\n{self.last_code}")
        elif payload.get("answer"):
            parts.append(f"Answer:\n{str(payload['answer']).strip()}")
        elif approach:
            parts.append(f"Answer:\n{approach}")
        self.output.delete("1.0", "end")
        self.output.insert("1.0", "\n\n".join(parts) or "No answer returned.")
        self.status_var.set("Ready.")
        if auto_type and (self.last_code or payload.get("answer")):
            self.type_into_active_app()

    def _render_error(self, message: str) -> None:
        self.busy = False
        self.capture_btn.config(state="normal")
        self.status_var.set("Error.")
        self.output.delete("1.0", "end")
        self.output.insert("1.0", message)

    def run(self) -> None:
        self.root.mainloop()


ERROR_ALREADY_EXISTS = 183
_INSTANCE_MUTEX = None


def acquire_single_instance_mutex() -> bool:
    """Ensure only one Stealth Overlay process runs at a time on Windows."""
    global _INSTANCE_MUTEX
    if sys.platform != "win32":
        return True
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateMutexW.argtypes = [wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR]
    kernel32.CreateMutexW.restype = wintypes.HANDLE
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL
    mutex = kernel32.CreateMutexW(None, False, "Local\\BrowserAssistantStealthOverlayMutex")
    err = ctypes.get_last_error()
    if not mutex:
        return True
    if err == ERROR_ALREADY_EXISTS:
        kernel32.CloseHandle(mutex)
        return False
    _INSTANCE_MUTEX = mutex
    return True


if __name__ == "__main__":
    if not acquire_single_instance_mutex():
        sys.exit(0)
    url = os.getenv("BROWSER_ASSISTANT_URL", "http://127.0.0.1:8000")
    token = os.getenv("BROWSER_ASSISTANT_TOKEN", "")
    start_hidden = "--hidden" in sys.argv
    StealthOverlayApp(server_url=url, api_token=token, start_hidden=start_hidden).run()
