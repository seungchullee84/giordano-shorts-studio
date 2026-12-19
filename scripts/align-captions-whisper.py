#!/usr/bin/env python3
"""
지오다노 숏츠등록기 — faster-whisper 0.01초 정밀 자막 강제 정렬 모듈
사용법:
  python scripts/align-captions-whisper.py --wav <narration.wav> --cues <cues.json> --out <aligned.json> [--model small]
"""
import argparse
import difflib
import json
import os
import re
import subprocess
import sys
import time

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")


def clean_hangul(text: str) -> str:
    txt = re.sub(r"<[^>]*>", "", str(text or ""))
    return re.sub(r"[^0-9A-Za-z가-힣]", "", txt).lower()


def decode_audio_16k(wav_path: str):
    import numpy as np

    pcm = subprocess.check_output(
        [
            "ffmpeg",
            "-v",
            "error",
            "-i",
            wav_path,
            "-ar",
            "16000",
            "-ac",
            "1",
            "-f",
            "f32le",
            "pipe:1",
        ]
    )
    return np.frombuffer(pcm, dtype=np.float32)


_MODEL_CACHE = {}


def get_whisper_model(model_name: str):
    from faster_whisper import WhisperModel

    m = _MODEL_CACHE.get(model_name)
    if m is None:
        m = WhisperModel(model_name, device="cpu", compute_type="int8")
        _MODEL_CACHE[model_name] = m
    return m


def align_cues(wav_path: str, cues: list, model_name: str = "small", audio_delay: float = 0.16, max_end: float = 999.0):
    t0 = time.time()
    audio_np = decode_audio_16k(wav_path)
    model = get_whisper_model(model_name)
    segments, _ = model.transcribe(
        audio_np,
        language="ko",
        word_timestamps=True,
        vad_filter=True,
    )

    char_times = []
    for seg in segments:
        if not seg.words:
            continue
        for w in seg.words:
            cw = clean_hangul(w.word.strip())
            if not cw:
                continue
            dur = max(0.01, float(w.end) - float(w.start))
            for i, ch in enumerate(cw):
                st = float(w.start) + dur * (i / len(cw))
                en = float(w.start) + dur * ((i + 1) / len(cw))
                char_times.append((ch, st, en))

    if not char_times:
        return cues, {"matched": 0, "total": len(cues), "elapsed": round(time.time() - t0, 2)}

    full_str = "".join(c for c, _, _ in char_times)

    # 각 자막 토막의 발음 텍스트(matchText 우선, 없으면 mainText)로 전역 최적 매칭
    cue_spans = []
    script_buf = []
    pos = 0
    for c in cues:
        key = clean_hangul(c.get("matchText") or c.get("mainText") or "")
        cue_spans.append((pos, pos + len(key)))
        script_buf.append(key)
        pos += len(key)
    script_str = "".join(script_buf)

    matcher = difflib.SequenceMatcher(None, script_str, full_str, autojunk=False)
    script_to_whisper = {}
    for block in matcher.get_matching_blocks():
        for offset in range(block.size):
            script_to_whisper[block.a + offset] = block.b + offset

    aligned = []
    matched_count = 0
    prev_end = 0.08

    for idx, c in enumerate(cues):
        nc = dict(c)
        s0, s1 = cue_spans[idx]
        span_len = max(1, s1 - s0)
        old_st = float(c.get("startSec", 0.16))
        old_en = float(c.get("endSec", old_st + 1.5))

        mapped = [script_to_whisper[p] for p in range(s0, s1) if p in script_to_whisper]
        if len(mapped) >= max(2, int(span_len * 0.25)):
            w_first = mapped[0]
            w_last = mapped[-1]
            # 첫/끝 미매칭 문자 수만큼 자연 보간
            first_mapped_pos = next(p for p in range(s0, s1) if p in script_to_whisper)
            last_mapped_pos = next(p for p in range(s1 - 1, s0 - 1, -1) if p in script_to_whisper)
            avg_char_dur = max(0.06, min(0.22, (char_times[w_last][2] - char_times[w_first][1]) / max(1, last_mapped_pos - first_mapped_pos + 1)))
            lead_pad = (first_mapped_pos - s0) * avg_char_dur
            tail_pad = (s1 - 1 - last_mapped_pos) * avg_char_dur

            st = max(0.08, char_times[w_first][1] - lead_pad + audio_delay - 0.04)
            en = char_times[w_last][2] + tail_pad + audio_delay + 0.06
            matched_count += 1
        else:
            st = max(prev_end + 0.04, old_st)
            en = max(st + 0.5, old_en)

        st = round(max(0.08, st), 2)
        en = round(min(max_end, max(st + 0.4, en)), 2)
        nc["startSec"] = st
        nc["endSec"] = en
        aligned.append(nc)
        prev_end = en

    # 토막 간 경계 깔끔 정렬 (겹침 0% + 불필요한 빈 틈 0.28초 이내 연결)
    for i in range(len(aligned) - 1):
        cur = aligned[i]
        nxt = aligned[i + 1]
        if cur["endSec"] > nxt["startSec"] - 0.04:
            mid = round((cur["endSec"] + nxt["startSec"]) / 2.0, 2)
            cur["endSec"] = round(max(cur["startSec"] + 0.35, mid - 0.02), 2)
            nxt["startSec"] = round(max(cur["endSec"] + 0.04, mid + 0.02), 2)
        elif nxt["startSec"] - cur["endSec"] <= 0.28:
            # 짧은 숨 틈은 앞 자막을 살짝 연장해 깜빡임 방지
            cur["endSec"] = round(nxt["startSec"] - 0.04, 2)

    aligned = [c for c in aligned if c["endSec"] - c["startSec"] >= 0.32 and c["startSec"] < max_end - 0.35]
    return aligned, {
        "matched": matched_count,
        "total": len(cues),
        "elapsed": round(time.time() - t0, 2),
    }


def run_daemon(default_model: str = "small"):
    # 상주 워커 모드: stdin으로 JSON 1줄 요청을 받아 모델 재로딩 없이 1~2초 만에 정렬 결과 반환
    sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
    sys.stdin.reconfigure(encoding="utf-8")
    get_whisper_model(default_model)
    print(json.dumps({"ready": True, "model": default_model}, ensure_ascii=False), flush=True)
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            if req.get("cmd") == "quit":
                break
            wav_path = req["wav"]
            cues_path = req["cues"]
            out_path = req["out"]
            m_name = req.get("model") or default_model
            delay = float(req.get("delay", 0.16))
            max_end = float(req.get("maxEnd", 999.0))
            with open(cues_path, "r", encoding="utf-8-sig") as f:
                cues = json.load(f)
            aligned, stats = align_cues(wav_path, cues, m_name, delay, max_end)
            with open(out_path, "w", encoding="utf-8") as f:
                json.dump({"cues": aligned, "stats": stats}, f, ensure_ascii=False, indent=2)
            print(json.dumps({"ok": True, "stats": stats}, ensure_ascii=False), flush=True)
        except Exception as e:
            print(json.dumps({"ok": False, "error": str(e)}, ensure_ascii=False), flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--daemon", action="store_true")
    ap.add_argument("--wav", required=False)
    ap.add_argument("--cues", required=False)
    ap.add_argument("--out", required=False)
    ap.add_argument("--model", default="small")
    ap.add_argument("--delay", type=float, default=0.16)
    ap.add_argument("--max-end", type=float, default=999.0)
    args = ap.parse_args()

    if args.daemon:
        run_daemon(args.model)
        return

    if not args.wav or not args.cues or not args.out:
        raise ValueError("--wav, --cues, --out 인자가 필요합니다.")

    with open(args.cues, "r", encoding="utf-8-sig") as f:
        cues = json.load(f)

    aligned, stats = align_cues(args.wav, cues, args.model, args.delay, args.max_end)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump({"cues": aligned, "stats": stats}, f, ensure_ascii=False, indent=2)
    print(f"WHISPER_ALIGN_OK matched={stats['matched']}/{stats['total']} elapsed={stats['elapsed']}s")


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print(f"WHISPER_ALIGN_ERR: {e}", file=sys.stderr)
        sys.exit(1)
