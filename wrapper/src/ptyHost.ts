import * as pty from "node-pty";
import os from "node:os";

export interface PtyHostOptions {
  command: string;             // e.g. "claude" or "claude.cmd"
  args?: string[];
  cwd: string;
  env?: Record<string, string>;
  /** Called when the child process exits. */
  onExit?: (code: number) => void;
}

export class PtyHost {
  private term: pty.IPty | undefined;

  constructor(private opts: PtyHostOptions) {}

  start(): void {
    const shell = this.opts.command;
    const args = this.opts.args ?? [];

    this.term = pty.spawn(shell, args, {
      name: "xterm-256color",
      cols: process.stdout.columns ?? 80,
      rows: process.stdout.rows ?? 30,
      cwd: this.opts.cwd,
      env: { ...process.env, ...(this.opts.env ?? {}) } as Record<
        string,
        string
      >,
    });

    // PTY → parent stdout
    this.term.onData((data) => process.stdout.write(data));

    // parent stdin → PTY
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(true);
    }
    process.stdin.resume();
    process.stdin.on("data", (chunk) => this.term?.write(chunk.toString()));

    // Resize forwarding
    process.stdout.on("resize", () => {
      this.term?.resize(
        process.stdout.columns ?? 80,
        process.stdout.rows ?? 30
      );
    });

    this.term.onExit(({ exitCode }) => {
      if (process.stdin.isTTY) {
        process.stdin.setRawMode(false);
      }
      this.opts.onExit?.(exitCode);
    });
  }

  /** Write text to the PTY's stdin, appending a newline so it submits like a typed line. */
  writeInjectedInput(text: string): void {
    if (!this.term) return;
    this.term.write(text);
    this.term.write(os.EOL); // CRLF on Windows, LF elsewhere — matches what a real keyboard would produce
  }

  /** Raw key injection — write exactly the bytes given, no trailing newline.
   *  Use for single keys ('y'), arrow sequences ('\x1b[A'), or anything where
   *  an implicit newline would corrupt the input. */
  writeKeys(text: string): void {
    if (!this.term) return;
    this.term.write(text);
  }

  /** Send ESC to interrupt Claude. */
  interrupt(): void {
    this.term?.write("\x1b");
  }

  stop(): void {
    this.term?.kill();
  }
}
