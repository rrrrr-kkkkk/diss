from contextlib import ExitStack, contextmanager
from datetime import datetime, timezone
import os
from pathlib import Path
import stat
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field
from sqlalchemy import insert, select, update

from app.modules.files.model import changes, folders
from app.modules.records.repository import RecordError, now_utc


class FolderGrant(BaseModel):
    operation_id: UUID
    path: str = Field(min_length=1, max_length=1000)
    mode: Literal["read", "read_write"] = "read"


def blocked():
    return RecordError(403, "Access blocked. Choose a location inside an allowed local folder.")


def segments(path):
    parts = path.replace("\\", "/").split("/") if path else []
    if any(part in {"", ".", ".."} or ":" in part or any(ord(char) < 32 for char in part) for part in parts):
        raise blocked()
    return parts


def safe_attributes(info):
    return not (stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400)


@contextmanager
def open_folder(root, parts):
    try:
        components = [*root.parts[1:], *parts]
        with ExitStack() as stack:
            if os.name == "nt":
                import ctypes
                from ctypes import wintypes

                kernel = ctypes.WinDLL("kernel32", use_last_error=True)
                create_file = kernel.CreateFileW
                create_file.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                                        wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
                create_file.restype = wintypes.HANDLE
                close = kernel.CloseHandle
                close.argtypes = [wintypes.HANDLE]
                if kernel.GetDriveTypeW(wintypes.LPCWSTR(root.anchor)) == 4:
                    raise blocked()
                target = Path(root.anchor)
                is_reserved = getattr(os.path, "isreserved", None)
                for component in components:
                    if component.rstrip(" .") != component or (is_reserved(component) if is_reserved else Path(component).is_reserved()):
                        raise blocked()
                    target /= component
                    handle = create_file(str(target), 0x80, 0x3, None, 3, 0x02200000, None)
                    if handle in (None, ctypes.c_void_p(-1).value):
                        raise blocked()
                    stack.callback(close, handle)
                    info = target.lstat()
                    if not safe_attributes(info) or not stat.S_ISDIR(info.st_mode):
                        raise blocked()
                yield target
            else:
                flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
                descriptor = os.open(root.anchor, flags)
                stack.callback(os.close, descriptor)
                for component in components:
                    descriptor = os.open(component, flags, dir_fd=descriptor)
                    stack.callback(os.close, descriptor)
                yield descriptor
    except (OSError, ValueError):
        raise blocked() from None


def local_path(raw):
    path = Path(raw)
    if not path.is_absolute() or path.anchor.startswith(("\\\\", "//")):
        raise blocked()
    segments("/".join(path.parts[1:]))
    return path


def folder_view(row):
    return {key: row[key] for key in ("id", "path", "label", "mode", "created_at")}


class FolderService:
    def __init__(self, engine):
        self.engine = engine

    def list(self):
        with self.engine.connect() as connection:
            return [folder_view(row) for row in connection.execute(
                select(folders).where(folders.c.revoked_at.is_(None)).order_by(folders.c.created_at)
            ).mappings()]

    def add(self, request):
        path = local_path(request.path)
        key = os.path.normcase(str(path))
        grant_id = str(request.operation_id)
        with self.engine.begin() as connection:
            connection.exec_driver_sql("BEGIN IMMEDIATE")
            previous = connection.execute(select(folders).where(folders.c.id == grant_id)).mappings().first()
            if previous:
                if previous["path_key"] != key or previous["mode"] != request.mode or previous["revoked_at"]:
                    raise RecordError(409, "Start a new request to change folder access.")
                return folder_view(previous)
            if connection.scalar(select(folders.c.id).where(folders.c.path_key == key, folders.c.revoked_at.is_(None))):
                raise RecordError(409, "This folder is already allowed.")
            with open_folder(path, []):
                row = {"id": grant_id, "path": str(path), "path_key": key, "label": (path.name or path.anchor)[:120],
                       "mode": request.mode, "created_at": now_utc()}
                connection.execute(insert(folders).values(**row))
                return folder_view(row)

    def revoke(self, grant_id):
        with self.engine.begin() as connection:
            connection.execute(update(folders).where(folders.c.id == grant_id, folders.c.revoked_at.is_(None))
                               .values(revoked_at=now_utc()))
        return {"revoked": True}

    def browse(self, grant_id, path, offset, limit):
        parts = segments(path)
        with self.engine.connect() as connection:
            row = connection.execute(select(folders).where(
                folders.c.id == grant_id, folders.c.revoked_at.is_(None)
            )).mappings().first()
            if not row:
                raise blocked()
            with open_folder(local_path(row["path"]), parts) as handle, os.scandir(handle) as directory:
                entries = []
                for entry in directory:
                    try:
                        info = entry.stat(follow_symlinks=False)
                    except OSError:
                        continue
                    is_folder = stat.S_ISDIR(info.st_mode)
                    if not safe_attributes(info) or not (is_folder or stat.S_ISREG(info.st_mode)):
                        continue
                    entries.append({"name": entry.name, "kind": "folder" if is_folder else "file",
                                    "size": None if is_folder else info.st_size,
                                    "modified_at": datetime.fromtimestamp(info.st_mtime, timezone.utc).isoformat()})
        entries.sort(key=lambda item: (item["kind"] != "folder", item["name"].casefold(), item["name"]))
        return {"entries": entries[offset:offset + limit], "total": len(entries), "path": "/".join(parts)}

    def changes(self, after, limit):
        with self.engine.connect() as connection:
            rows = connection.execute(select(changes).where(changes.c.sequence > after)
                                      .order_by(changes.c.sequence).limit(limit)).mappings().all()
        return {"items": [dict(row) for row in rows], "next_after": rows[-1]["sequence"] if rows else after}
