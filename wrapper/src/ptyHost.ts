import * as pty from "node-pty";
import os from "node:os";

export interface PtyHostOptions {
  command: string;             // resolved executable (Windows: full path with extension)
  args?: string[];
  cwd: string;
  env?: Record<string, string>;
  /** Called when the child process exits. */
  onExit?: (code: number) => void;
  /** When false, do NOT mutate process.stdin/stdout — use onData to receive
   *  PTY output, and the parent terminal is left untouched. Default true. */
  passthrough?: boolean;
  /** Receives every chunk emitted by the PTY. Always fires; independent of passthrough. */
  onData?: (data: string) => void;
}

export class PtyHost {
  private term: pty.IPty | undefined;
  private stdinListener: ((chunk: Buffer) => void) | undefined;
  private resizeListener: (() => void) | undefined;

  constructor(private opts: PtyHostOptions) {}

  private detachStdio(): void {
    if (this.stdinListener) {
      process.stdin.off("data", this.stdinListener);
      this.stdinListener = undefined;
      if (process.stdin.isTTY) {
        process.stdin.setRawMode(false);
      }
      process.stdin.pause();
    }
    if (this.resizeListener) {
      process.stdout.off("resize", this.resizeListener);
      this.resizeListener = undefined;
    }
  }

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

    // Always invoke onData if provided (independent of passthrough).
    if (this.opts.onData) {
      this.term.onData((data) => this.opts.onData!(data));
    }

    const passthrough = this.opts.passthrough !== false;
    if (passthrough) {
      // PTY → parent stdout
      this.term.onData((data) => process.stdout.write(data));

      // parent stdin → PTY
      if (process.stdin.isTTY) {
        process.stdin.setRawMode(true);
      }
      process.stdin.resume();
      this.stdinListener = (chunk: Buffer) =>
        this.term?.write(chunk.toString());
      process.stdin.on("data", this.stdinListener);

      // Resize forwarding
      this.resizeListener = () => {
        this.term?.resize(
          process.stdout.columns ?? 80,
          process.stdout.rows ?? 30
        );
      };
      process.stdout.on("resize", this.resizeListener);
    }

    this.term.onExit(({ exitCode }) => {
      this.detachStdio();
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
    this.detachStdio();
    this.term?.kill();
  }
}
