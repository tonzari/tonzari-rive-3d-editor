// One headless `rive --commands` process: write a line, get its one-line
// answer. The build log arrives on stderr and is kept for error reports.
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createInterface } from "node:readline";

export class RiveSession {
  private proc: ChildProcessWithoutNullStreams;
  private waiting: Array<(line: string) => void> = [];
  private log: string[] = [];
  exited = false;

  constructor(dir: string, viewport: { width: number; height: number }) {
    this.proc = spawn("rive", [dir, "--commands", `--viewport=${viewport.width}x${viewport.height}`]);
    createInterface({ input: this.proc.stdout }).on("line", (line) => this.waiting.shift()?.(line));
    createInterface({ input: this.proc.stderr }).on("line", (line) => {
      this.log.push(line);
      if (this.log.length > 400) this.log.shift();
    });
    this.proc.on("error", (error) => {
      this.log.push(`could not start rive: ${error.message}`);
      this.finish();
    });
    this.proc.on("exit", () => this.finish());
  }

  private finish(): void {
    this.exited = true;
    for (const resolve of this.waiting.splice(0)) resolve("err exited: the rive process ended");
  }

  send(line: string): Promise<string> {
    if (this.exited) return Promise.resolve("err exited: the rive process ended");
    return new Promise((resolve) => {
      this.waiting.push(resolve);
      this.proc.stdin.write(line + "\n");
    });
  }

  /** Where the log stands now; pass it to `logSince` to read what came after. */
  mark(): number {
    return this.log.length;
  }

  /** Error and script console lines logged since `mark`, without timestamps. */
  logSince(mark: number): string[] {
    return this.log
      .slice(mark)
      .filter((line) => /\berror\b|\bconsole\b|failed|could not/i.test(line))
      .map((line) => line.replace(/^\[[\d:.]+\]\s*/, ""));
  }

  quit(): void {
    if (!this.exited) this.proc.stdin.end("quit\n");
  }
}
