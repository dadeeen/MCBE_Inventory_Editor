"""Windows file properties shared by the PyInstaller app and the Rust scanner."""

import re
import shutil
import subprocess
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DESCRIPTIONS = {
    "MCBEInventoryEditor.exe": "MCBE Inventory Editor",
    "mcbe-scan.exe": "MCBE Read-Only World Scanner",
}


def project_version() -> str:
    with (ROOT / "pyproject.toml").open("rb") as source:
        return str(tomllib.load(source)["project"]["version"])


def file_properties(filename: str, version: str) -> tuple[tuple[int, ...], dict[str, str]]:
    # Keep any pre-release suffix in the display version. Win32 uses four WORDs.
    match = re.fullmatch(r"([0-9]+)\.([0-9]+)\.([0-9]+)(?:[.-]?[a-zA-Z][a-zA-Z0-9.-]*)?(?:\+[a-zA-Z0-9.-]+)?", version)
    if not match or any(int(part) > 65535 for part in match.groups()):
        raise ValueError(f"Invalid Windows product version: {version}")
    parts = (*map(int, match.groups()), 0)
    return parts, {
        "CompanyName": "dadeeen",
        "FileDescription": DESCRIPTIONS[filename],
        "FileVersion": ".".join(map(str, parts)),
        "InternalName": Path(filename).stem,
        "LegalCopyright": "© 2026 dadeeen",
        "OriginalFilename": filename,
        "ProductName": "Minecraft Bedrock Inventory Editor",
        "ProductVersion": version,
    }


def _resource_compiler() -> Path:
    # Outside a VS developer shell, the Windows SDK is usually absent from PATH.
    import winreg

    if compiler := shutil.which("rc.exe"):
        return Path(compiler)
    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows Kits\Installed Roots") as key:
            kits = Path(winreg.QueryValueEx(key, "KitsRoot10")[0])
    except FileNotFoundError as exc:
        raise FileNotFoundError("Building mcbe-scan.exe requires the Windows SDK.") from exc
    compilers = [path for path in (kits / "bin").glob("10.*/x64/rc.exe") if re.fullmatch(r"10\.\d+\.\d+\.\d+", path.parents[1].name)]
    if not compilers:
        raise FileNotFoundError("Building mcbe-scan.exe requires the Windows SDK resource compiler (rc.exe).")
    return max(compilers, key=lambda path: tuple(map(int, path.parents[1].name.split("."))))


def scanner_resource(work: Path) -> Path:
    """Compile the scanner's VERSIONINFO before linking and computing its pinned digest."""
    parts, fields = file_properties("mcbe-scan.exe", project_version())
    numbers = ",".join(map(str, parts))
    strings = "\n".join(f'        VALUE "{key}", "{value}"' for key, value in fields.items())
    source = work / "scan.rc"
    source.write_text(
        f"""1 VERSIONINFO
FILEVERSION {numbers}
PRODUCTVERSION {numbers}
FILEOS 0x40004
FILETYPE 1
BEGIN
    BLOCK "StringFileInfo"
    BEGIN
        BLOCK "040904B0"
        BEGIN
{strings}
        END
    END
    BLOCK "VarFileInfo"
    BEGIN
        VALUE "Translation", 0x0409, 1200
    END
END
""",
        encoding="utf-16",
    )
    resource = work / "scan.res"
    subprocess.run([_resource_compiler(), "/nologo", "/fo", resource, source], check=True)
    return resource
