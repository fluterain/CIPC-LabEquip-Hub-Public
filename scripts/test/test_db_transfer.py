"""Run with python3 scripts/test/test_db_transfer.py on Ubuntu or macOS."""

import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
import zipfile


SCRIPT = Path(__file__).resolve().parents[1] / "db-transfer.py"


class DatabaseTransferTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.data = self.root / "new data"
        self.data.mkdir()
        self.source = self.root / "old #1.sqlite"
        self.db = sqlite3.connect(self.source)
        self.addCleanup(self.db.close)
        self.db.execute("PRAGMA journal_mode=WAL")
        for name in ("users", "equipment", "reservations", "meeting_rooms", "audit_logs", "maintenance_records"):
            self.db.execute(f'CREATE TABLE "{name}" (id INTEGER PRIMARY KEY, value TEXT)')
        self.db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        self.db.execute("INSERT INTO maintenance_records VALUES (1, '维修记录')")
        self.db.execute("INSERT INTO equipment VALUES (1, '光谱仪')")
        self.db.commit()
        self.archive = self.root / "lab-db.zip"
        self.cli("export", self.archive, "--source", self.source)

    def cli(self, *args, success=True):
        result = subprocess.run([sys.executable, str(SCRIPT), *map(str, args)], cwd=self.root,
                                text=True, capture_output=True)
        self.assertEqual(result.returncode == 0, success, result.stderr)
        return result

    def restore(self, archive=None, success=True):
        return self.cli("import", archive or self.archive, "--data-dir", self.data.name, success=success)

    def test_roundtrip_includes_committed_wal_and_all_tables(self):
        self.assertGreater(Path(str(self.source) + "-wal").stat().st_size, 0)
        self.assertEqual(self.archive.stat().st_mode & 0o777, 0o600)
        result = self.restore()
        self.assertIn('"equipment": 1', result.stdout)
        target = self.data / "production.sqlite"
        self.assertEqual(target.stat().st_mode & 0o777, 0o600)
        with sqlite3.connect(target) as db:
            self.assertEqual(db.execute("SELECT value FROM equipment").fetchone(), ("光谱仪",))
            self.assertEqual(db.execute("SELECT value FROM maintenance_records").fetchone(), ("维修记录",))
        db.close()
        original = target.read_bytes()
        self.restore(success=False)
        self.assertEqual(original, target.read_bytes())

    def test_refuses_stale_sidecars_and_existing_export(self):
        original = self.archive.read_bytes()
        self.cli("export", self.archive, "--source", self.source, success=False)
        self.assertEqual(original, self.archive.read_bytes())
        for suffix in ("-wal", "-shm", "-journal"):
            sidecar = self.data / ("production.sqlite" + suffix)
            sidecar.write_bytes(b"keep")
            self.restore(success=False)
            self.assertEqual(list(self.data.iterdir()), [sidecar])
            self.assertEqual(sidecar.read_bytes(), b"keep")
            sidecar.unlink()

    def test_invalid_imports_do_not_install_anything(self):
        with zipfile.ZipFile(self.archive) as z:
            snapshot = z.read("production.sqlite")
            manifest = json.loads(z.read("manifest.json"))
        cases = {
            "database": (snapshot + b"bad", manifest),
            "counts": (snapshot, {**manifest, "counts": {}}),
            "format": (snapshot, {**manifest, "format": "other"}),
        }
        for key, (data, info) in cases.items():
            with self.subTest(key=key):
                archive = self.root / (key + ".zip")
                with zipfile.ZipFile(archive, "w") as z:
                    z.writestr("production.sqlite", data)
                    z.writestr("manifest.json", json.dumps(info))
                self.restore(archive, success=False)
                self.assertEqual(list(self.data.iterdir()), [])
        truncated = self.root / "truncated.zip"
        truncated.write_bytes(self.archive.read_bytes()[:57])
        self.restore(truncated, success=False)
        self.assertEqual(list(self.data.iterdir()), [])

    def test_rejects_missing_and_unrelated_source(self):
        unknown = self.root / "unknown.sqlite"
        output = self.root / "other.zip"
        self.cli("export", output, "--source", unknown, success=False)
        self.assertFalse(unknown.exists())
        unknown.touch()
        self.cli("export", output, "--source", unknown, success=False)
        self.assertFalse(output.exists())


if __name__ == "__main__":
    unittest.main()
