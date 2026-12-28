# Build only in the isolated environment described in docs/desktop.md.
from pathlib import Path

from PyInstaller.utils.hooks import collect_dynamic_libs, copy_metadata
from PyInstaller.utils.win32 import versioninfo

ROOT = Path(SPECPATH).resolve().parents[1]
import sys

sys.path.insert(0, str(ROOT))
from scripts.build_desktop import ssl_runtime_data_files
from scripts.build_scan import desktop_scan_files
from scripts.make_release_zip import should_include
from scripts.runtime_layout import iter_runtime_files
from scripts.windows_version import file_properties, project_version

parts, fields = file_properties("MCBEInventoryEditor.exe", project_version())
version = versioninfo.VSVersionInfo(
    ffi=versioninfo.FixedFileInfo(filevers=parts, prodvers=parts),
    kids=[
        versioninfo.StringFileInfo([versioninfo.StringTable("040904B0", [versioninfo.StringStruct(k, v) for k, v in fields.items()])]),
        versioninfo.VarFileInfo([versioninfo.VarStruct("Translation", [0x0409, 1200])]),
    ],
)
scan_files, scan_hook = desktop_scan_files(Path(workpath))
data = [(str(ROOT / "pyproject.toml"), "."), *ssl_runtime_data_files(), *scan_files]
for path in iter_runtime_files(ROOT):
    relative = path.relative_to(ROOT)
    if relative.parts[0] in {"static", "templates", "mcbe_editor"} and path.suffix != ".py" and should_include(path):
        data.append((str(path), str(relative.parent)))
for package in ("flask", "waitress", "pywebview", "google-crc32c", "colorama"):
    data += copy_metadata(package, recursive=True)

a = Analysis(
    [str(ROOT / "desktop.py")],
    pathex=[str(ROOT)],
    binaries=collect_dynamic_libs("google_crc32c"),
    datas=data,
    runtime_hooks=[str(scan_hook)],
    hiddenimports=["webview.platforms.edgechromium", "webview.platforms.winforms"],
    # CFFI's optional compiler imports build tools that the frozen app never uses.
    excludes=["tkinter", "PyQt5", "PyQt6", "PySide2", "PySide6", "gi", "cefpython3", "pytest", "numpy", "leveldb", "amulet_nbt", "setuptools", "wheel"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, [], exclude_binaries=True, name="MCBEInventoryEditor", icon=str(ROOT / "packaging/windows/app.ico"), version=version, console=False, upx=False)
coll = COLLECT(exe, a.binaries, a.datas, name="MCBEInventoryEditor", upx=False)
