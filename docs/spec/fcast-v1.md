# `.fcast` v1 Format Specification

**Status:** Stable (v1)  
**Media Type:** `application/vnd.forkcast+json`  
**Recommended Extension:** `.fcast.json`  
**Encoding:** UTF-8 JSON

A `.fcast` document combines an asciicast-inspired timed terminal output stream with portable, command-boundary filesystem and environment diff checkpoints. It is designed to remain compact, human-readable, and Git-diffable.

---

## 1. Top-Level Structure (`ForkCastFile`)

```ts
export interface ForkCastFile {
  version: 1;
  meta: ForkCastMeta;
  initialState: SandboxState;
  checkpoints: Checkpoint[];
  events: CastEvent[];
}
```

| Field | Type | Required | Description |
| :--- | :--- | :--- | :--- |
| `version` | `1` | Yes | Format major version. Breaking changes require `version: 2`. |
| `meta` | `ForkCastMeta` | Yes | Display metadata, terminal dimensions, adapter identifier, and optional challenge spec. |
| `initialState` | `SandboxState` | Yes | Complete initial workspace state at `t = 0`. |
| `checkpoints` | `Checkpoint[]` | Yes | Ordered array of command-boundary state diffs. |
| `events` | `CastEvent[]` | Yes | Ordered array of `[timeSec, type, data]` tuples. |

---

## 2. Metadata (`ForkCastMeta` & `CastChallenge`)

```ts
export interface ChallengeCheck {
  label: string;
  command: string;
}

export interface CastChallenge {
  goal: string;
  verify: string;
  hint?: string;
  checks?: ChallengeCheck[];
}

export interface ForkCastMeta {
  id?: string;
  title: string;
  description?: string;
  cols: number;
  rows: number;
  adapter: string;
  runtime?: string;
  createdAt: string; // ISO-8601 timestamp
  author?: string;
  prompt?: string;
  challenge?: CastChallenge;
  suggestions?: string[];
  branch?: {
    capture: "pty-output";
    parentId?: string;
    parentTitle: string;
    parentCreatedAt: string;
    parentTimeSec: number;
    parentCheckpointId?: string;
  };
}
```

- A branch is a self-contained v1 recording. At branch time zero, `initialState` holds the parent workspace reconstructed at `parentTimeSec`. The optional parent fields are descriptive provenance. Loading a branch never fetches a parent or executes a recorded command.
- For `capture: "pty-output"`, output events contain the PTY display stream. Checkpoints represent successful VFS snapshots with `command: ""` and `exitCode: 0`. The PTY exposes only the exit status of the shell itself. Checkpoint environments preserve the parent frame's exported environment.
- `title`: Non-empty string describing the recording.
- `cols`, `rows`: Positive integers specifying the recorded terminal viewport. Playback locks to these dimensions to preserve exact ANSI line wrapping.
- `adapter`: Non-empty identifier of the recording runtime (e.g., `"bashkit-wasm"`).
- `runtime`: Optional version pin for the runtime engine (e.g., `"bashkit-wasm@0.25.0"`).
- `createdAt`: Non-empty, parseable ISO-8601 date-time string (`!Number.isNaN(Date.parse(createdAt))`).
- `prompt`: Optional template rendered in LineEditor mode; `{cwd}` is substituted with the current working directory.
- `challenge`: Optional interactive task definition for live takeover verification:
  - `goal`: Non-empty task description shown to the learner.
  - `verify`: Non-empty shell command executed in a clean snapshot clone (`exitCode === 0` indicates pass).
  - `hint`: Optional human-readable hint (hidden behind a non-spoiler toggle in `<fork-cast>`).
  - `checks`: Optional non-empty array (max 20 items) of `{ label, command }` sub-checks rendered individually in the Challenge bar checklist.
- `suggestions`: Optional array (max 20 items) of non-empty shell command strings rendered as one-click **Try in Take Over** chips by `<fork-cast>`.

---

## 3. Sandbox State, Files, and Diffs

```ts
export type FileEntry =
  | string
  | { encoding: "base64"; data: string; mode?: number };

export interface SandboxState {
  cwd: string;
  env: Record<string, string>;
  files: Record<string, FileEntry>;
  dirs?: string[];
}

export interface DirsDiff {
  add: string[];
  delete: string[];
}

export interface FsDiff {
  set: Record<string, FileEntry>;
  delete: string[];
  dirs?: DirsDiff;
}
```

- A string `FileEntry` represents UTF-8 text content.
- An object `FileEntry` with `encoding: "base64"` stores binary content and an optional numeric POSIX `mode`.
- `dirs` (optional) tracks empty directories explicitly so directory-only commands (`mkdir`, `rmdir`) survive state reconstruction.
- **State Reconstruction**: `reconstructStateAt(cast, timeSec)` folds `initialState` and every checkpoint `cp` where `cp.timeSec <= timeSec` in order:
  1. Delete paths listed in `cp.fsDiff.delete`.
  2. Insert or overwrite paths listed in `cp.fsDiff.set`.
  3. Apply `cp.fsDiff.dirs` (`delete` then `add`) when directory tracking is present.
  4. Replace `cwd` with `cp.cwd` and `env` with `cp.env`.

---

## 4. Checkpoints & Events

```ts
export interface Checkpoint {
  id: string;
  timeSec: number;
  command: string;
  exitCode: number;
  cwd: string;
  env: Record<string, string>;
  fsDiff: FsDiff;
  label?: string;
  caption?: string;
}

export type CastEvent = [timeSec: number, type: "o" | "c", data: string];
```

- Checkpoint `id` values MUST be non-empty and unique across the cast.
- `exitCode` MUST be an integer.
- `timeSec` values in both `checkpoints` and `events` MUST be finite, non-negative, and **monotonically non-decreasing**.
- Event type `"o"` writes terminal output bytes/text to the viewport.
- Event type `"c"` marks a checkpoint boundary; `data` MUST reference an existing `checkpoint.id`.
- **Mid-Command Takeover Semantics**: If a viewer clicks **Take Over** between checkpoint `k` and `k + 1`, the player deterministically hydrates checkpoint `k` (or `initialState` if `timeSec < checkpoints[0].timeSec`).

---

## 5. Path Normalization & Environment Rules

- Every path in `cwd`, `files` keys, `dirs`, `fsDiff.set` keys, `fsDiff.delete`, and `fsDiff.dirs.{add,delete}` MUST be a **safe absolute POSIX path**:
  - Begins with `/`.
  - Contains no NUL (`\0`) byte.
  - Contains no raw parent-traversal (`..`) path segment (`/(^|\/)\.\.(\/|$)/`).
- Default tracked workspace root is `/workspace`. Adapters exclude system directories (e.g., `/bin`, `/proc`, `/dev`) from snapshots and diffs.
- Ephemeral shell internals MUST be stripped from captured `env` maps:
  `_`, `SHLVL`, `OLDPWD`, `PWD`, `RANDOM`, `SECONDS`, `LINENO`, `BASH_COMMAND`, `PIPESTATUS`.

---

## 6. Default Validator Resource Limits

To protect static hosts and browsers from malformed or hostile recordings, `validateCast()` enforces default bounds (overridable via `Partial<CastValidationLimits>`):

| Limit | Default Value | Description |
| :--- | :--- | :--- |
| `maxFiles` | `500` | Maximum unique file paths across `initialState.files` and checkpoint diffs (and `initialState.files` entry count). |
| `maxFileBytes` | `1 MiB` (`1,048,576`) | Maximum encoded byte length per individual file entry. |
| `maxTotalBytes` | `10 MiB` (`10,485,760`) | Maximum cumulative byte length across all file entries in the cast. |
| `maxCheckpoints` | `1,000` | Maximum number of checkpoint objects. |
| `maxEvents` | `100,000` | Maximum number of event tuples. |

For string entries, byte size is measured in UTF-8 via `TextEncoder`. For base64 entries, decoded byte size is bounded using `Math.ceil((data.length * 3) / 4)`.

---

## 7. Versioning & v1.1 Extension Policy

- **Minor / Backward-Compatible Additions (stay on `version: 1`)**: New optional properties (such as `dirs`, `meta.challenge`, `meta.suggestions`, or `checkpoints[].suggestions`) MUST be safely ignorable by older v1 players.
- **Asciinema Import**: `importAsciinemaV2()` supports both asciicast **v2** (absolute timestamps) and **v3** (relative delta timestamps + `term.cols`/`term.rows`), mapping `"m"` marker tuples into non-destructive `Checkpoint` entries and `"c"` events.
- **Breaking Changes**: Removing or changing the semantics of required v1 fields requires incrementing `version` to `2` and providing a migration utility in `@forkcast/core`.
- **Machine-Readable Schema**: See [`schemas/fcast.v1.schema.json`](../../schemas/fcast.v1.schema.json).
