#!/usr/bin/env python3
"""Runs inside WSL (read-only). Prints one JSON object describing every training run folder.

    python3 runs_probe.py /root/finetune/runs

For each runs/<name>/: train_config.json, metrics.jsonl (live loss and progress, from train.py),
the newest trainer_state.json (loss per step, if a checkpoint
was kept), loss lines found in any *.log in the run folder, and which outputs exist (lora, gguf).
"""
import glob, json, os, re, sys, time

LOSS = re.compile(r"""['"]loss['"]\s*:\s*['"]?([0-9.eE+-]+)""")
EVAL = re.compile(r"""['"]eval_loss['"]\s*:\s*['"]?([0-9.eE+-]+)""")


def read_json(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def from_metrics(run):
    """runs/<name>/metrics.jsonl, written live by train.py's MetricsLogger."""
    path = os.path.join(run, "metrics.jsonl")
    if not os.path.isfile(path):
        return None, None
    pts, ev, start, end, last, max_steps = [], [], None, None, None, None
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            try:
                r = json.loads(line)
            except ValueError:
                continue
            if r.get("max_steps"):
                max_steps = r["max_steps"]
            if r.get("event") == "start":
                start, pts, ev, end = r.get("time"), [], [], None
            elif r.get("event") == "end":
                end = r.get("time")
            else:
                if "loss" in r:
                    pts.append([r.get("step"), r["loss"]])
                if "eval_loss" in r:
                    ev.append([r.get("step"), r["eval_loss"]])
            if r.get("step") is not None:
                last = r
    step = (last or {}).get("step") or 0
    progress = {"step": step, "maxSteps": max_steps, "started": start, "ended": end,
                "lastTime": (last or {}).get("time"), "mtime": os.path.getmtime(path)}
    loss = {"train": pts, "eval": ev, "source": "metrics.jsonl"} if (pts or ev) else None
    return loss, progress


def loss_from_state(run):
    states = glob.glob(os.path.join(run, "checkpoints", "checkpoint-*", "trainer_state.json"))
    if not states:
        return None
    newest = max(states, key=lambda p: int(re.sub(r"\D", "", os.path.basename(os.path.dirname(p))) or 0))
    st = read_json(newest) or {}
    pts, ev = [], []
    for h in st.get("log_history", []):
        if "loss" in h and "step" in h:
            pts.append([h["step"], h["loss"]])
        if "eval_loss" in h and "step" in h:
            ev.append([h["step"], h["eval_loss"]])
    return {"train": pts, "eval": ev, "source": os.path.relpath(newest, run)}


def loss_from_logs(run):
    pts, ev, src = [], [], None
    for log in sorted(glob.glob(os.path.join(run, "*.log"))):
        try:
            with open(log, encoding="utf-8", errors="replace") as f:
                for line in f:
                    m = LOSS.search(line)
                    if m and "eval_loss" not in line:
                        pts.append([len(pts) + 1, float(m.group(1))]); src = os.path.basename(log)
                    e = EVAL.search(line)
                    if e:
                        ev.append([len(pts), float(e.group(1))])
        except Exception:
            pass
    return {"train": pts, "eval": ev, "source": src} if pts else None


def main(root):
    out = {"root": root, "exists": os.path.isdir(root), "now": time.time(), "runs": []}
    if out["exists"]:
        for run in sorted(glob.glob(os.path.join(root, "*", ""))):
            run = run.rstrip("/")
            name = os.path.basename(run)
            try:
                mtime = max(os.path.getmtime(p) for p in [run] + glob.glob(os.path.join(run, "**"), recursive=True))
            except ValueError:
                mtime = os.path.getmtime(run)
            m_loss, progress = from_metrics(run)
            out["runs"].append({
                "name": name,
                "mtime": mtime,
                "config": read_json(os.path.join(run, "train_config.json")),
                "progress": progress,
                "loss": m_loss or loss_from_state(run) or loss_from_logs(run),
                "hasLora": os.path.isdir(os.path.join(run, "lora")),
                "gguf": [os.path.basename(p) for p in glob.glob(os.path.join(run, "gguf", "*.gguf"))],
            })
    json.dump(out, sys.stdout)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "/root/finetune/runs")
