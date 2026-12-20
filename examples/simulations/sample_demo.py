#!/usr/bin/env python3
"""SAMPLE experiment for the Ninth Dimension ML Simulations view. It only demonstrates the reporting format:
lines that start with "ND " followed by JSON, and files written to $ND_OUT. It is not a research experiment."""
import json, math, os, time

def nd(**kw):
    print("ND " + json.dumps(kw), flush=True)

out = os.environ.get("ND_OUT", ".")
steps = 40
rows = []
for i in range(1, steps + 1):
    y = math.exp(-i / 15) * math.cos(i / 3)
    nd(progress=i / steps, message=f"step {i} of {steps}")
    nd(metric="damped wave", x=i, y=round(y, 4))
    nd(metric="envelope", x=i, y=round(math.exp(-i / 15), 4))
    rows.append((i, y))
    time.sleep(0.15)
with open(os.path.join(out, "sample_wave.csv"), "w") as f:
    f.write("step,value\n" + "".join(f"{i},{y:.6f}\n" for i, y in rows))
nd(result={"kind": "SAMPLE (format demo)", "steps": steps, "final value": round(rows[-1][1], 4)})
