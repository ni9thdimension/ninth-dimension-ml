# Ninth Dimension ML

**Your own AI lab on one GPU.** A free, local control room for people who run and fine-tune open models with
Ollama on a gaming laptop or a single-GPU desktop.

## Why use it

Running models locally means juggling a terminal for `ollama ps`, another for `nvidia-smi`, a folder of training
logs, a scheduled task you hope ran last night, and a guess about whether the new fine-tune is better than the
last one. Ninth Dimension ML puts all of that in one window, live, without sending anything to the cloud.

- **See what your GPU and models are doing right now:** memory, load, temperature and power every 2 seconds,
  which model is loaded and how much of it sits on the GPU versus the CPU.
- **Retrain on your own data every night, safely:** each nightly fine-tune becomes a new model version, and you
  can roll back or switch versions with one click (it calls your own retrain scripts; see
  [Training pipeline](#training-pipeline-optional)).
- **Know whether a fine-tune helped:** live loss curves while it trains, then score base and fine-tuned models on
  the same held-out questions and compare.
- **Keep your data healthy:** example counts for every dataset, what was skipped and why, and disk space for
  models and WSL.
- **Run experiments and watch them live:** list your scripts once, press Run, and see progress, metrics and output
  files stream in. A graph view redraws a knowledge graph whenever its file or git repo changes.

Private by design: it listens on `127.0.0.1` only, reads local files and APIs, and changes nothing unless you press
a button and confirm the exact command. One Node.js file, no npm dependencies, works offline.

**Who it is for:** hobbyists, researchers and small teams fine-tuning 4B to 9B models (for example with
Unsloth/LoRA in WSL) on a single GPU with 8 GB or more, mainly on Windows. It is early (v1.0.0): the server and its API are
covered by automated tests, while the Windows scripts and the look in a real browser have had less testing.
Contributions are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

<!-- Screenshot placeholder: add docs/screenshot-overview.png once a real screenshot exists. -->

## What you get

| View | Shows |
|---|---|
| Overview | A live "core" instrument for GPU load, memory and temperature (sampled every 2 s), the model in memory and its GPU/CPU split, schedule state, last nightly result, dataset size, live event feed |
| Models | Every Ollama model (size, parameters, quantisation), models in memory, trained versions per base name with examples, loss and check result. Buttons: Roll back, Use a version, Use base model |
| Nightly | Task Scheduler state, next and last run, last result, nightly and training logs with a viewer. Buttons: Pause or Resume, Dry run, Run now |
| Training | Live loss and eval-loss curves with "step x of y" and time left, from training logs, `metrics.jsonl` or `trainer_state.json`; GPU load, memory and power |
| Evaluate | Asks a model held-out questions and scores the answers (word-overlap F1, or a judge model with a rubric). Results are saved so you can compare a base model with its fine-tune |
| Graph | A live force-directed graph read from a `graph.json` file or a git repo, redrawn when the file changes |
| Simulations | Runs experiment scripts you list in `simulations.json` and streams their progress, metrics, results and output files |
| Data | Dataset report, every `.jsonl` file in your setup folder with its example count, disk space (free space, Ollama models folder, WSL disk) |

Charts use Apache ECharts. All motion stops when Windows "Animation effects" is off (reduced motion). Status is
always shown by text or shape as well as colour.

## Requirements

- Windows 10 or 11 (the server itself also runs on Linux and macOS; the GPU, schedule and WSL panels then show
  what they can)
- [Node.js](https://nodejs.org/) 22 or newer on `PATH`
- [Ollama](https://ollama.com/) running on `http://127.0.0.1:11434`
- An NVIDIA GPU with `nvidia-smi` on `PATH` for the GPU panels
- Optional: WSL 2 with a Linux distro, for training runs and `wsl` experiments
- Optional: Git for Windows, to pull the graph and experiments from a git repo
- Microsoft Edge or Google Chrome for the app window (any browser works at the address)

No npm install. ECharts 6.1.0 and the Michroma and IBM Plex fonts are bundled in `public/vendor/` so it works
offline.

## Install on Windows

```powershell
git clone https://github.com/ni9thdimension/ninth-dimension-ml
cd ninth-dimension-ml\windows
powershell -ExecutionPolicy Bypass -File .\install.ps1 -DryRun     # shows what it would do and what it can see
powershell -ExecutionPolicy Bypass -File .\install.ps1             # Start-menu shortcut
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Desktop    # also a desktop shortcut
```

`install.ps1` writes `config.json` from `config.default.json` and creates the shortcuts. Nothing is copied
elsewhere and no admin rights are needed. Pass `-SetupDir <folder>` to point it at your training setup folder
(see below); the default is the folder that holds `ninth-dimension-ml`.

Open **Ninth Dimension ML** from the Start menu. The shortcut starts `server.mjs` hidden on
`http://127.0.0.1:7199` and opens it in an Edge (or Chrome) app window. The server stops itself 20 minutes after
the window closes. `windows\uninstall.ps1` removes the shortcuts and stops the server; your models and data stay.

Without the installer, or on another system:

```bash
node server.mjs            # then open http://127.0.0.1:7199
node server.mjs --check    # print what it can see, then exit
```

## Configuration

Edit `config.json` next to `server.mjs` (never `config.default.json`). Empty values mean the default.

| Key | Default | Meaning |
|---|---|---|
| `port` | `7199` | Local port (also `ND_PORT`) |
| `ollamaUrl` | `http://127.0.0.1:11434` | Ollama API |
| `setupDir` | parent folder of the app | Your training setup: `auto-update\`, `datasets\`, `finetune\data\` |
| `autoUpdateDir` | `%USERPROFILE%\local-llm\auto-update` | Where the nightly job writes its state and logs |
| `dshHome` | `%DSH_HOME%` or `%USERPROFILE%\.dsh` | Chat sessions counted on the Data view, if you use a harness that stores sessions there |
| `baseNames` | `[]` | Ollama model names whose trained versions (`<name>-v<date>`) appear on the Models view |
| `taskName` | `Local model nightly retrain` | Task Scheduler task shown on the Nightly view |
| `distro`, `wslUser` | `Ubuntu-24.04`, `root` | WSL distro and user for training runs and `wsl` experiments |
| `finetuneDir` | `/root/finetune` | Training folder inside WSL; runs are read from `<finetuneDir>/runs` |
| `powershell`, `wsl`, `nvidiaSmi` | `powershell.exe`, `wsl.exe`, `nvidia-smi` | Commands used |
| `idleExitMinutes` | `20` | Stop the server this long after the last window closes (`0` never) |
| `research.dir` | `%USERPROFILE%\local-llm\research` | Local folder for `graph\` and `simulations\` |
| `research.repoUrl` | empty (off) | Git repo to pull the graph and experiments from (`https://`, `git@` or `file://`); `none` also turns it off |
| `research.repoBranch` | the repo's default | Branch to pull |
| `research.pullMinutes` | `10` | How often to pull |

Other folders: evaluations go to `%USERPROFILE%\local-llm\evals\`, simulation runs to
`%USERPROFILE%\local-llm\simulations\runs\`.

## Training pipeline (optional)

The Models, Nightly and Data views read the files a nightly retraining job writes. The job itself is not part of
this repo; bring your own. Each file is optional, and a view shows only what exists.

In `autoUpdateDir`:

| File | Contents |
|---|---|
| `config.json` | `{ "baseName": "my-model", ... }`: the base name the nightly job manages |
| `current.txt` | First line: the version `baseName` points to now |
| `history.json` | Array of `{ "version", "time", "examples", "newExamples", "rated", "loss", "healthy", "promoted" }` |
| `last-run.json` | `{ "time", "result", "reason", "version", "log" }` |
| `data\last-report.json` | The dataset report shown on the Data view |
| `logs\nightly-*.log`, `logs\train-*.log` | Logs. Training logs are parsed for `{'loss': ...}` lines (Hugging Face Trainer style); a line containing `GGUF_READY` marks a finished run |

The buttons run PowerShell scripts in `<setupDir>\auto-update\` and show the exact command before you confirm:

| Button | Runs |
|---|---|
| Roll back / Use a version / Use base model | `model-version.ps1 -Rollback` / `-Use <version>` / `-UseBase` |
| Pause / Resume schedule | `install-schedule.ps1 -Disable` / `-Enable` |
| Dry run / Run now | `nightly-retrain.ps1 -DryRun` / `nightly-retrain.ps1` |

If a script is missing, the button reports that and does nothing. A version name is accepted only if Ollama
lists it.

### Training runs and live loss curves

`lib/runs_probe.py` runs inside WSL (read-only) and describes each `<finetuneDir>/runs/<name>/` folder:
`train_config.json`, `metrics.jsonl`, the newest `checkpoints/checkpoint-*/trainer_state.json`, loss lines in
any `*.log`, and whether LoRA or GGUF outputs exist. WSL is only read when it is already running or when you
press Read WSL runs.

For a live curve, have your training script append one JSON object per line to `runs/<name>/metrics.jsonl`:

```json
{"event": "start", "time": 1766200000, "max_steps": 300}
{"step": 10, "loss": 1.84, "learning_rate": 0.0002, "time": 1766200042}
{"step": 50, "eval_loss": 1.61, "time": 1766200210}
{"event": "end", "time": 1766201300}
```

A Hugging Face `TrainerCallback` that writes these lines from `on_log` is enough.

## Evaluation files

Any `*eval*.jsonl` in the setup folder is offered. Two kinds are recognised:

| Kind | Line format | Scoring |
|---|---|---|
| chat | `{"messages": [{"role": "system", ...}, {"role": "user", ...}, {"role": "assistant", "content": "<reference>"}]}` | Word overlap with the reference (F1, 0 to 100). Rough: a right answer in other words scores lower |
| rubric | `{"question": "...", "grounded_answer_must_cover": "..."}` | A judge model you pick grades each answer 0, 1 or 2 (shown as 0, 50, 100) |

Answers use temperature 0 and thinking off. Open a result to read every answer and the judge's reason. A small
judge model can be wrong.

## Graph view: `graph.json`

Where it reads from: the git repo's `graph\` (if `research.repoUrl` is set), then `<research.dir>\graph\`, then
the sample in `examples\graph\`. Across these folders the newest `*.json` that is not `*.sample.json` wins. The
file is checked every 2 seconds while the window is open; on a change the graph redraws, keeps node positions,
and new or changed nodes glow.

```json
{
  "title": "My graph",
  "version": "1",
  "nodes": [ { "id": "n1", "label": "Node one", "status": "verified", "group": "methods", "new": false, "note": "optional" } ],
  "links": [ { "source": "n1", "target": "n2", "status": "caveat", "source_ref": "where this link comes from", "label": "optional" } ]
}
```

`status` is one of `verified` (filled circle), `caveat` (hollow circle), `problem` (triangle), `done` (diamond),
`open` (dashed circle and dashed links). Anything else shows as `open` with a note. `edges` is accepted for
`links` and `name` for `id`. Links to unknown nodes are skipped and listed.

## Simulations view: `simulations.json`

Where experiments come from, first match per `id` wins: the git repo's `simulations\`, then
`<research.dir>\simulations\`, then the sample in `examples\simulations\`.

```json
{
  "title": "My experiments",
  "experiments": [
    { "id": "e1", "title": "E1 Sparsify", "description": "What it does", "runner": "wsl",
      "command": ["python3", "e1.py"], "cwd": ".", "timeoutMinutes": 30 }
  ]
}
```

`runner` is `wsl` (runs inside `distro` as `wslUser`, in the manifest's folder) or `windows`. A run starts only
when you press Run or Run all and confirm; Stop ends it. An experiment reports by printing lines that start with
`ND ` followed by JSON, flushed:

```
ND {"progress": 0.4, "message": "pruning edges"}
ND {"metric": "error", "x": 12, "y": 0.134}
ND {"result": {"edges kept": 0.62, "error": 0.134}}
```

Files written to the folder in `ND_OUT` (png, svg, csv, json, txt) are listed with the run. The dashboard shows
only what the script prints and writes. `examples\simulations\sample_demo.py` shows the format.

## Pulling from a git repo

Set `research.repoUrl`. The dashboard clones it to `<research.dir>\repo` and runs `git pull --ff-only` every
`pullMinutes` and when you press Pull now. It only downloads. It never prompts for a password in the background
(`GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`), so for a private repo sign in once by cloning it yourself;
Git Credential Manager opens a browser sign-in and remembers it:

```powershell
git clone <repo-url> "$env:USERPROFILE\local-llm\research\repo"
```

Without git or a repo, the local folder is used.

## Security

- Binds to `127.0.0.1` only and refuses requests for other hosts.
- Every action needs a per-session token from the page and a same-origin request; unknown actions and file paths
  outside the known folders are refused.
- Actions run only fixed scripts with fixed arguments, after you confirm them in the page.

## Tests

```bash
node tests/test_server.mjs
```

Starts the server against a mock Ollama, fixture files and stand-ins for `nvidia-smi`, `powershell` and `wsl`
(including `wsl.exe`'s UTF-16 output), and checks every endpoint, the live stream, loss parsing, evaluations,
cloning and pulling a real local git repo, graph source order and change events, and running and cancelling the
sample simulation. Needs Node 22+, git, bash and python3. The PowerShell scripts, the Task Scheduler query and the
app window are not covered by the tests.

## Contributing

Bug reports, ideas and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md): fork, branch, run
`node tests/test_server.mjs`, open a pull request. Contributions are accepted under MIT OR Apache-2.0.

## Licence

Licensed under either of

- Apache License, Version 2.0 ([LICENSE-APACHE](LICENSE-APACHE))
- MIT licence ([LICENSE-MIT](LICENSE-MIT))

at your option. SPDX: `MIT OR Apache-2.0`.

Unless you explicitly state otherwise, any contribution you intentionally submit for inclusion in this work, as
defined in the Apache-2.0 licence, shall be dual licensed as above, without any additional terms or conditions.

Bundled third-party files keep their own licences: Apache ECharts (Apache-2.0,
`public/vendor/ECHARTS-LICENSE.txt`) and the Michroma and IBM Plex fonts (SIL Open Font License 1.1,
`public/vendor/fonts/OFL-*.txt`).
