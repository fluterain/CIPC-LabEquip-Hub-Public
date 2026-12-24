#!/usr/bin/env python3
"""在旧机导出实验室整库快照，在新机将已校验的快照导入空的 Dockge 数据目录。"""

import argparse
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import sys
import tempfile
import zipfile
import zlib


DB_NAME = "production.sqlite"
DOCKGE_DATA = Path("/var/lib/cipc-labequip-dockge/data")
SOURCES = (Path("/var/lib/cipc-labequip/data") / DB_NAME, DOCKGE_DATA / DB_NAME)
TABLES = ("users", "equipment", "reservations", "meeting_rooms", "audit_logs")
FORMAT = "cipc-labequip-snapshot-v1"


def find_source():
    candidates = [p for p in SOURCES if p.is_file()]
    if len(candidates) != 1:
        raise ValueError("未能唯一确定生产库。请核对旧服务的 DATA_FILE，并用 --source 指定宿主机数据库路径。")
    return candidates[0]


def snapshot_counts(path):
    # This is a private, closed, standalone snapshot, so no WAL lookup is needed.
    uri = path.resolve().as_uri() + "?mode=ro&immutable=1"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("SQLite 完整性检查失败。")
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        missing = set(TABLES) - tables
        if missing:
            raise ValueError("快照缺少业务表：" + ", ".join(sorted(missing)))
        return {name: db.execute(f'SELECT COUNT(*) FROM "{name}"').fetchone()[0] for name in TABLES}


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def publish(staged, destination):
    # Same filesystem. link() fails atomically if a file appeared in the meantime.
    with staged.open("rb") as stream:
        os.fsync(stream.fileno())
    os.link(staged, destination)
    directory = os.open(destination.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def export_db(source, archive):
    source = source.resolve(strict=True)
    if os.path.lexists(archive):
        raise ValueError(f"导出文件已存在，请换一个文件名：{archive}")
    print(f"导出源库：{source}", flush=True)
    with tempfile.TemporaryDirectory(prefix=".cipc-export-", dir=archive.parent) as work:
        snapshot = Path(work) / DB_NAME
        # Same transactionally consistent export as backup-db.mjs, including committed WAL.
        with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as db:
            db.execute("VACUUM INTO ?", (str(snapshot),))
        counts = snapshot_counts(snapshot)
        manifest = {"format": FORMAT, "sha256": sha256(snapshot), "counts": counts}
        staged = Path(work) / "transfer.zip"
        with zipfile.ZipFile(staged, "x", compression=zipfile.ZIP_DEFLATED) as output:
            output.write(snapshot, DB_NAME)
            output.writestr("manifest.json", json.dumps(manifest))
        # Keep the private export readable by the administrator who invoked sudo.
        if os.geteuid() == 0 and os.environ.get("SUDO_UID") and os.environ.get("SUDO_GID"):
            os.chown(staged, int(os.environ["SUDO_UID"]), int(os.environ["SUDO_GID"]))
        publish(staged, archive)
    print(f"导出完成：{archive.absolute()}")
    return counts


def unpack(archive, snapshot):
    with zipfile.ZipFile(archive) as source:
        if sorted(source.namelist()) != sorted((DB_NAME, "manifest.json")):
            raise ValueError("备份包应只含 production.sqlite 和 manifest.json。")
        if source.getinfo("manifest.json").file_size > 16384:
            raise ValueError("备份清单过大。")
        manifest = json.loads(source.read("manifest.json"))
        if not isinstance(manifest, dict) or manifest.get("format") != FORMAT:
            raise ValueError("备份包格式或版本不匹配。")
        if source.getinfo(DB_NAME).file_size > shutil.disk_usage(snapshot.parent).free:
            raise ValueError("目标磁盘空间不足。")
        with source.open(DB_NAME) as src, snapshot.open("xb") as dst:
            shutil.copyfileobj(src, dst)
        if sha256(snapshot) != manifest.get("sha256"):
            raise ValueError("备份包内数据库的 SHA-256 校验失败。")
        counts = snapshot_counts(snapshot)
        if manifest.get("counts") != counts:
            raise ValueError("业务表记录数与导出清单不符。")
        return counts


def import_db(archive, data_dir):
    if not data_dir.is_dir():
        raise ValueError("目标数据目录不存在。请先按部署说明准备 Dockge 的数据目录。")
    data_dir = data_dir.resolve()
    owner = data_dir.stat()
    if data_dir == DOCKGE_DATA and owner.st_uid != 1000:
        raise ValueError("请按部署说明将 Dockge 数据目录交给容器用户 1000:1000。")
    if any(data_dir.iterdir()):
        raise ValueError(f"目标数据目录非空，导入已中止：{data_dir}")
    with tempfile.TemporaryDirectory(prefix=".cipc-import-", dir=data_dir) as work:
        staging_dir = Path(work)
        snapshot = staging_dir / DB_NAME
        counts = unpack(archive, snapshot)
        if os.geteuid() == 0:
            os.chown(snapshot, owner.st_uid, owner.st_gid)
        elif snapshot.stat().st_uid != owner.st_uid:
            raise ValueError("请用目标数据目录的所有者或 sudo 执行导入。")
        if any(entry != staging_dir for entry in data_dir.iterdir()):
            raise ValueError("导入过程中目标目录出现其他文件。请确认新服务已停止。")
        destination = data_dir / DB_NAME
        publish(snapshot, destination)
    print(f"导入完成：{destination.absolute()}")
    return counts


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="operation", required=True)
    export = commands.add_parser("export", help="在源机导出一个私有 ZIP 备份")
    export.add_argument("archive", type=Path, help="新备份包路径，如 lab-db.zip")
    export.add_argument("--source", type=Path, help="旧库的宿主机路径，默认检查 systemd 和 Dockge 的标准位置")
    restore = commands.add_parser("import", help="在新机导入备份包，栈须停止，目标目录须为空")
    restore.add_argument("archive", type=Path, help="从旧机接收的 ZIP 备份")
    restore.add_argument("--data-dir", type=Path, default=DOCKGE_DATA, help=f"已准备好的空目录，默认 {DOCKGE_DATA}")
    args = parser.parse_args()
    os.umask(0o077)
    if args.operation == "export":
        counts = export_db(args.source or find_source(), args.archive)
    else:
        counts = import_db(args.archive, args.data_dir)
    print("核对记录数：" + json.dumps(counts, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, sqlite3.Error, zipfile.BadZipFile, zlib.error, RuntimeError) as exc:
        sys.exit(f"操作失败：{exc}")
