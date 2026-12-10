#!/usr/bin/env python3
"""Local audio analysis helper used by HuiAgent's audio_analyze tool.

The helper is intentionally a standalone process: it can transcribe speech or
song vocals with faster-whisper, optionally isolate vocals with Demucs, and
report tempo/beat positions with librosa. All paths come from command-line
arguments so the Electron process never has to build a shell command string.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import traceback
from pathlib import Path
from typing import Any

MAX_SEGMENTS = 500
MAX_WORDS_PER_SEGMENT = 120
MAX_BEATS = 400


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--language", default="")
    parser.add_argument("--model", default="small")
    parser.add_argument("--prompt", default="")
    parser.add_argument("--isolate-vocals", action="store_true")
    parser.add_argument(
        "--no-auto-isolate", dest="auto_isolate", action="store_false", default=True
    )
    parser.add_argument("--include-words", action="store_true")
    parser.add_argument("--include-beats", action="store_true")
    return parser.parse_args()


def run_binary(command: list[str], timeout_seconds: int) -> subprocess.CompletedProcess:
    return subprocess.run(
        command,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=timeout_seconds,
        check=False,
    )


def binary(name: str, env_name: str) -> str:
    configured = os.environ.get(env_name, "").strip()
    if configured:
        return configured
    found = shutil.which(name)
    if not found:
        raise RuntimeError(
            f"找不到 {name}。请安装 FFmpeg，或设置环境变量 {env_name} 指向可执行文件。"
        )
    return found


def ensure_ca_bundle() -> None:
    """Allow model downloads even when SSL_CERT_FILE points at a partial CA."""
    configured = os.environ.get("SSL_CERT_FILE", "").strip()
    if not configured:
        return
    try:
        import certifi

        target = Path(tempfile.gettempdir()) / "huiagent-ca-bundle.pem"
        parts = [Path(certifi.where()).read_bytes()]
        extra = Path(configured)
        if extra.is_file():
            parts.append(extra.read_bytes())
        target.write_bytes(b"\n".join(parts))
        os.environ["SSL_CERT_FILE"] = str(target)
        os.environ["REQUESTS_CA_BUNDLE"] = str(target)
    except Exception:
        pass


def probe_audio(path: Path) -> dict[str, Any]:
    ffprobe = binary("ffprobe", "FFPROBE_PATH")
    result = run_binary(
        [
            ffprobe,
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            str(path),
        ],
        60,
    )
    if result.returncode != 0:
        message = result.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"ffprobe 无法读取音频：{message or '未知错误'}")
    payload = json.loads(result.stdout.decode("utf-8", errors="replace") or "{}")
    streams = payload.get("streams") or []
    audio_stream = next(
        (stream for stream in streams if stream.get("codec_type") == "audio"), None
    )
    fmt = payload.get("format") or {}
    duration = fmt.get("duration") or (audio_stream or {}).get("duration")
    return {
        "durationSeconds": round(float(duration), 3) if duration else None,
        "formatName": fmt.get("format_name"),
        "bitRate": int(fmt["bit_rate"]) if fmt.get("bit_rate") else None,
        "codec": (audio_stream or {}).get("codec_name"),
        "sampleRate": int(audio_stream["sample_rate"])
        if (audio_stream or {}).get("sample_rate")
        else None,
        "channels": (audio_stream or {}).get("channels"),
    }


def convert_to_wav(source: Path, target: Path) -> None:
    ffmpeg = binary("ffmpeg", "FFMPEG_PATH")
    result = run_binary(
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
            str(source),
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            str(target),
        ],
        900,
    )
    if result.returncode != 0:
        message = result.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"FFmpeg 转码失败：{message or '未知错误'}")


def isolate_vocals(source: Path, work_dir: Path) -> tuple[Path, list[str]]:
    warnings: list[str] = []
    separated = work_dir / "separated"
    result = run_binary(
        [
            sys.executable,
            "-m",
            "demucs",
            "--two-stems=vocals",
            "-n",
            "htdemucs",
            "--out",
            str(separated),
            str(source),
        ],
        1800,
    )
    vocals = separated / "htdemucs" / source.stem / "vocals.wav"
    if result.returncode != 0 or not vocals.is_file():
        message = result.stderr.decode("utf-8", errors="replace").strip()
        warnings.append(
            "人声分离失败，已改用原始音轨转写"
            + (f"：{message[-400:]}" if message else "")
        )
        return source, warnings
    return vocals, warnings


def analyze_beats(wav_path: Path) -> dict[str, Any]:
    try:
        import librosa
        import numpy as np
    except Exception as exc:  # pragma: no cover - optional dependency
        return {"error": f"librosa 不可用：{exc}"}
    try:
        samples, sample_rate = librosa.load(str(wav_path), sr=None, mono=True)
        tempo, beat_frames = librosa.beat.beat_track(y=samples, sr=sample_rate)
        tempo_value = float(np.atleast_1d(tempo)[0])
        beat_times = librosa.frames_to_time(beat_frames, sr=sample_rate)
        return {
            "tempoBpm": round(tempo_value, 2),
            "halfTimeBpm": round(tempo_value / 2, 2)
            if tempo_value >= 100
            else None,
            "beats": [round(float(value), 3) for value in beat_times[:MAX_BEATS]],
            "beatCount": int(len(beat_times)),
        }
    except Exception as exc:  # pragma: no cover - defensive
        return {"error": f"节拍分析失败：{exc}"}


def transcribe(
    wav_path: Path,
    model_name: str,
    language: str,
    prompt: str,
    include_words: bool,
) -> dict[str, Any]:
    from faster_whisper import WhisperModel

    model_path = Path(model_name)
    local_only = model_path.is_dir()
    download_root = os.environ.get("HUIAGENT_WHISPER_CACHE", "").strip() or None
    model = WhisperModel(
        str(model_path) if local_only else model_name,
        device="cpu",
        compute_type="int8",
        local_files_only=local_only,
        download_root=download_root,
    )
    segments, info = model.transcribe(
        str(wav_path),
        language=language or None,
        beam_size=5,
        vad_filter=True,
        condition_on_previous_text=False,
        word_timestamps=include_words,
        initial_prompt=prompt or None,
    )
    rows: list[dict[str, Any]] = []
    texts: list[str] = []
    for segment in segments:
        text = segment.text.strip()
        if not text:
            continue
        row: dict[str, Any] = {
            "start": round(segment.start, 3),
            "end": round(segment.end, 3),
            "text": text,
        }
        if include_words and segment.words:
            row["words"] = [
                {
                    "start": round(word.start, 3),
                    "end": round(word.end, 3),
                    "word": word.word,
                    "probability": round(float(word.probability), 4),
                }
                for word in segment.words[:MAX_WORDS_PER_SEGMENT]
            ]
        rows.append(row)
        texts.append(text)
        if len(rows) >= MAX_SEGMENTS:
            break
    return {
        "language": info.language,
        "languageProbability": round(float(info.language_probability), 4),
        "durationSeconds": round(float(info.duration), 3),
        "text": "\n".join(texts)[:40000],
        "segments": rows,
    }


def write_result(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8"
    )


def main() -> int:
    args = parse_args()
    output = Path(args.output)
    started = time.time()
    source = Path(args.input)
    payload: dict[str, Any] = {
        "ok": False,
        "input": str(source),
        "warnings": [],
    }
    temporary_dir: Path | None = None
    try:
        if not source.is_file():
            raise RuntimeError(f"音频文件不存在：{source}")
        ensure_ca_bundle()
        payload["format"] = probe_audio(source)
        temporary_dir = Path(tempfile.mkdtemp(prefix="huiagent-audio-"))
        converted = temporary_dir / "source.wav"
        convert_to_wav(source, converted)

        analysis_audio = converted
        isolated = False
        if args.isolate_vocals:
            analysis_audio, warnings = isolate_vocals(converted, temporary_dir)
            payload["warnings"].extend(warnings)
            isolated = analysis_audio != converted

        transcript = transcribe(
            analysis_audio,
            args.model,
            args.language,
            args.prompt,
            args.include_words,
        )
        if not transcript["segments"] and not isolated and args.auto_isolate:
            retry_audio, retry_warnings = isolate_vocals(converted, temporary_dir)
            payload["warnings"].extend(retry_warnings)
            if retry_audio != converted:
                payload["warnings"].append(
                    "原始音轨未识别到人声，已自动分离人声后重试。"
                )
                transcript = transcribe(
                    retry_audio,
                    args.model,
                    args.language,
                    args.prompt,
                    args.include_words,
                )
                isolated = True
        payload.update(transcript)
        payload["isolatedVocals"] = isolated
        payload["model"] = args.model
        if not transcript["segments"]:
            payload["warnings"].append(
                "没有识别到可转写的人声；纯音乐、环境音或音量过低时属于正常结果。"
            )
        if args.include_beats:
            payload["beats"] = analyze_beats(converted)
        payload["elapsedSeconds"] = round(time.time() - started, 1)
        payload["ok"] = True
        write_result(output, payload)
        print(json.dumps({"ok": True, "output": str(output)}, ensure_ascii=False))
        return 0
    except Exception as exc:
        payload["error"] = str(exc)
        payload["traceback"] = traceback.format_exc()[-4000:]
        payload["elapsedSeconds"] = round(time.time() - started, 1)
        write_result(output, payload)
        print(
            json.dumps(
                {"ok": False, "error": str(exc), "output": str(output)},
                ensure_ascii=False,
            )
        )
        return 1
    finally:
        if temporary_dir:
            shutil.rmtree(temporary_dir, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
