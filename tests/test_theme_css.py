from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CSS_PATH = ROOT / "static" / "style.css"
CSS = CSS_PATH.read_text(encoding="utf-8")


_THEME_ALIASES = {
    "accent",
    "border",
    "surface",
    "surface-muted",
    "text-color",
    "text-muted",
    "success-color",
    "warning-color",
    "warning-text",
}
_LIGHT_TOKENS = {
    "control-bg",
    "control-border",
    "code-bg",
    "code-text",
    "success-text",
    "warning-text",
    "danger-text",
    "info-text",
    "floating-card-bg",
    "modal-card-bg",
    "modal-card-border",
    "browser-item-bg",
    "browser-item-border",
    "enchantment-text",
    "workspace-well-bg",
    "workspace-row-bg",
    "workspace-well-border",
}


def _defined_vars(css: str = CSS) -> set[str]:
    return set(re.findall(r"--([a-zA-Z0-9_-]+)\s*:", css))


def _used_vars() -> set[str]:
    return set(re.findall(r"var\(--([a-zA-Z0-9_-]+)", CSS))


def test_css_custom_properties_are_defined() -> None:
    assert _used_vars() <= _defined_vars()


def test_newer_theme_aliases_are_defined() -> None:
    assert _defined_vars() >= _THEME_ALIASES


def test_light_palette_defines_contrast_tokens() -> None:
    blocks = re.findall(r':root\[data-theme="light"\]\s*\{([^{}]*)\}', CSS)
    assert _defined_vars("\n".join(blocks)) >= _LIGHT_TOKENS
