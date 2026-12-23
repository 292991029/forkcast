import { BranchRecorder, type ForkCastFile, scanCastForSecrets } from "@forkcast/core";
import type { TakeoverCapture } from "./controller.js";

const MAX_SUBMISSION_BYTES = 16 * 1024 * 1024;

export interface SubmissionRecorderHandle {
  capture: TakeoverCapture;
  getCast(): ForkCastFile | null;
  reset(): void;
}

export function createSubmissionRecorder(onUpdate: () => void): SubmissionRecorderHandle {
  let recorder: BranchRecorder | null = null;
  let cast: ForkCastFile | null = null;
  let failed = false;

  const capture: TakeoverCapture = {
    start(parent, at, prompt) {
      recorder = new BranchRecorder(parent, at, prompt);
      cast = null;
      failed = false;
      onUpdate();
    },
    output(chunk) {
      if (failed) return;
      recorder?.write(chunk);
    },
    checkpoint(snapshot) {
      if (!recorder || failed) return;
      try {
        cast = recorder.append(snapshot, MAX_SUBMISSION_BYTES);
        onUpdate();
      } catch {
        failed = true;
      }
    },
    error() {
      failed = true;
    },
    canLeave() {
      return true;
    },
    end() {
      recorder = null;
      onUpdate();
    },
  };

  return {
    capture,
    getCast: () => cast,
    reset: () => {
      recorder = null;
      cast = null;
      failed = false;
    },
  };
}

export function confirmSubmissionSecrets(cast: ForkCastFile): boolean {
  const findings = scanCastForSecrets(cast);
  if (findings.length === 0) return true;
  const preview = findings
    .slice(0, 5)
    .map((f) => `- ${f.kind} (${f.location}): ${f.preview}`)
    .join("\n");
  return window.confirm(
    `Possible sensitive data detected in your submission:\n\n${preview}\n\nDownload anyway?`,
  );
}
