import subprocess
import sys
from pathlib import Path
from threading import Lock

picker_lock = Lock()


def choose_directory(initial: Path) -> str | None:
    if not picker_lock.acquire(blocking=False):
        raise BlockingIOError("A folder chooser is already open. Close it first.")
    try:
        result = subprocess.run(
            [sys.executable, "-X", "utf8", str(Path(__file__).resolve()), str(initial)],
            capture_output=True,
            encoding="utf-8",
            timeout=300,
            check=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        return result.stdout.rstrip("\r\n") or None
    finally:
        picker_lock.release()


def show_picker(initial: Path) -> None:
    import tkinter as tk
    from tkinter import filedialog

    root = tk.Tk()
    try:
        root.withdraw()
        root.attributes("-topmost", True)
        if not initial.is_dir():
            initial = initial.parent
        selected = filedialog.askdirectory(
            parent=root,
            title="Choose Lumi data folder",
            initialdir=str(initial if initial.is_dir() else Path.home()),
            mustexist=True,
        )
        if selected:
            print(Path(selected).resolve(strict=True))
    finally:
        root.destroy()


if __name__ == "__main__":
    show_picker(Path(sys.argv[1]))
