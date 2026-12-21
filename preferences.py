"""User-local DeepSeek settings. Never return the stored API key to a client."""
import base64
import ctypes
import json
import os
from pathlib import Path
import re
import tempfile

from repository import ReviewError

CONFIG = Path.home() / ".reviewpilot" / "config.json"
MODEL_ID = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,127}")


def protect(data, decrypt=False):
    """Windows DPAPI current-user scope, no interactive prompts."""
    class Blob(ctypes.Structure):
        _fields_ = [("size", ctypes.c_uint32), ("data", ctypes.c_void_p)]

    buf = ctypes.create_string_buffer(data)
    source = Blob(len(data), ctypes.addressof(buf))
    result = Blob()
    api = ctypes.WinDLL("crypt32", use_last_error=True)
    transform = api.CryptUnprotectData if decrypt else api.CryptProtectData
    transform.argtypes = [ctypes.POINTER(Blob), ctypes.c_void_p, ctypes.c_void_p,
                          ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(Blob)]
    if not transform(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(result)):
        raise OSError("DPAPI failed")
    try:
        return ctypes.string_at(result.data, result.size)
    finally:
        ctypes.windll.kernel32.LocalFree(ctypes.c_void_p(result.data))


def load():
    try:
        with CONFIG.open("rb") as fp:
            doc = json.loads(fp.read(16384))
        if not isinstance(doc, dict) or not MODEL_ID.fullmatch(doc.get("model", "")):
            raise ValueError
        if doc.get("source") == "env":
            key = ""
        elif doc.get("source") == "dpapi" and os.name == "nt":
            key = protect(base64.b64decode(doc["secret"], validate=True), True).decode()
        elif doc.get("source") == "file" and os.name != "nt":
            if CONFIG.stat().st_mode & 0o077:
                raise ValueError
            key = doc["secret"]
        else:
            raise ValueError
        if doc["source"] != "env" and not re.fullmatch(r"[!-~]{1,512}", key):
            raise ValueError
        return key, doc["model"]
    except FileNotFoundError:
        return "", ""
    except (OSError, TypeError, KeyError, ValueError, RecursionError):
        raise ReviewError("无法读取本机配置。请检查文件权限，或清除后重新配置。") from None


def get_key(typed):
    if typed.strip():
        return typed.strip()
    return load()[0] or os.environ.get("DEEPSEEK_API_KEY", "").strip()


def status():
    error = ""
    try:
        key, model = load()
    except ReviewError as exc:
        error = str(exc)
        key = model = ""
    env = bool(os.environ.get("DEEPSEEK_API_KEY", "").strip()) and not error
    return dict(hasKey=bool(key or env), savedModel=model if key or env else "",
                saved=bool(model or error), hasStoredKey=bool(key),
                configPath=str(CONFIG), protected=os.name == "nt", configError=error)


def save(key, model):
    if not MODEL_ID.fullmatch(model):
        raise ReviewError("请选择可用模型。")
    key = key.strip() or load()[0]
    doc = {"model": model}
    if key and not re.fullmatch(r"[!-~]{1,512}", key):
        raise ReviewError("密钥格式有误。")
    temporary = None
    try:
        if key and os.name == "nt":
            doc.update(source="dpapi", secret=base64.b64encode(protect(key.encode())).decode())
        elif key:
            doc.update(source="file", secret=key)
        elif os.environ.get("DEEPSEEK_API_KEY", "").strip():
            doc.update(source="env")  # Never persist a copy of an environment secret.
        else:
            raise ReviewError("没有可保存的密钥。")
        CONFIG.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=CONFIG.parent,
                                         delete=False) as fp:
            temporary = Path(fp.name)
            json.dump(doc, fp, indent=2)
        os.replace(temporary, CONFIG)
    except OSError:
        raise ReviewError("无法保存本机配置。请检查用户目录权限。") from None
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    return status()


def clear():
    try:
        CONFIG.unlink(missing_ok=True)
    except OSError as exc:
        raise ReviewError("无法清除本机配置，请检查用户目录权限。") from exc
    return status()
