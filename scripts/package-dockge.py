"""Build the teacher's Dockge stack archive from the working copy (Python 3)."""

import gzip
import hashlib
import io
import json
from pathlib import Path
import tarfile

ROOT = Path(__file__).resolve().parents[1]
STACK = ROOT / "deploy/dockge"
OUTPUT = ROOT / "output/lan-deployment"


def deployment_files():
    for name in ("compose.yaml", ".env.example", "nginx.conf.template", "README.md"):
        yield STACK / name, name
    yield ROOT / "scripts/db-transfer.py", "db-transfer.py"
    yield ROOT / "scripts/upgrade-dockge.sh", "upgrade-dockge.sh"
    yield ROOT / "LICENSE", "LICENSE"
    # Only ship public application assets and the runtime/maintenance entry points.
    # Never traverse the SQLite data directory or copy a local .env.
    runtime = ["package.json", "apps/api/server.mjs"]
    runtime += [str(p.relative_to(ROOT)) for p in sorted((ROOT / "apps/api/lib").glob("*.mjs"))]
    runtime += [
        f"apps/web/{name}" for name in (
            "index.html", "app.js", "styles.css", "favicon.svg",
            "tutorial.html", "tutorial.js", "tutorial-api.js",
        )
    ]
    runtime += [
        f"scripts/{name}.mjs" for name in (
            "bootstrap-admin", "backup-db", "restore-drill", "operations-check", "import-attendance-roster",
        )
    ]
    for name in runtime:
        yield ROOT / name, f"runtime/{name}"


def main():
    version = json.loads((ROOT / "package.json").read_text())["version"]
    buffer = io.BytesIO()
    with gzip.GzipFile(fileobj=buffer, mode="wb", mtime=0) as compressed:
        with tarfile.open(fileobj=compressed, mode="w") as archive:
            files = list(deployment_files())
            directories = {p for _, name in files for p in Path(name).parents}
            for directory in sorted(directories):
                info = tarfile.TarInfo(str(Path("cipc-labequip") / directory))
                info.type = tarfile.DIRTYPE
                info.mode = 0o755
                archive.addfile(info)
            for path, name in files:
                contents = path.read_bytes()
                info = tarfile.TarInfo(f"cipc-labequip/{name}")
                info.size = len(contents)
                info.mode = 0o644
                archive.addfile(info, io.BytesIO(contents))
    payload = buffer.getvalue()
    digest = hashlib.sha256(payload).hexdigest()
    OUTPUT.mkdir(parents=True, exist_ok=True)
    filename = f"cipc-labequip-dockge-v{version}-{digest[:8]}.tar.gz"
    (OUTPUT / filename).write_bytes(payload)
    (OUTPUT / f"{filename}.sha256").write_text(f"{digest}  {filename}\n")
    print(OUTPUT / filename)
    print(f"SHA-256 {digest}")


if __name__ == "__main__":
    main()
