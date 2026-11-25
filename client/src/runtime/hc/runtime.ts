// BoxRuntime over hc. hc's own addresses (`t7`) gain the box prefix (`box/t7`) on the way out
// and lose it on the way in; nothing hc-shaped leaves this file.
import type { Attachment, AttachHandlers, BoxRuntime, RunOptions, Size, TerminalAddress, TerminalInfo } from "../runtime";
import { HcConnection, HcError } from "./connection";
import { grid, Kind, u32 } from "./frames";

interface HcTerminal {
  address: string;
  name?: string | null;
  state: string;
  cols: number;
  rows: number;
}

const enc = new TextEncoder();
const DETACH_TIMEOUT_MS = 5_000;

export class HcBoxRuntime implements BoxRuntime {
  constructor(
    readonly box: string,
    private readonly conn: HcConnection,
  ) {}

  async run(options: RunOptions = {}): Promise<TerminalInfo> {
    const params: Record<string, unknown> = {};
    if (options.argv) params.argv = options.argv;
    if (options.cwd) params.cwd = options.cwd;
    if (options.name) params.name = options.name;
    if (options.size) params.size = { cols: options.size.cols, rows: options.size.rows };
    return this.info(await this.conn.call<HcTerminal>("terminal.run", params));
  }

  async get(terminal: string): Promise<TerminalInfo | null> {
    try {
      return this.info(await this.conn.call<HcTerminal>("terminal.get", { terminal: this.local(terminal) }));
    } catch (e) {
      if (e instanceof HcError && e.kind === "not_found") return null;
      throw e;
    }
  }

  async attach(address: TerminalAddress, size: Size, handlers: AttachHandlers): Promise<Attachment> {
    const conn = this.conn;
    let channel = -1;
    let ended = false;
    let detached: (() => void) | null = null;
    const end = (reason: Record<string, unknown>) => {
      if (ended) return;
      ended = true;
      detached?.();
      handlers.onEnd({
        reason: typeof reason.reason === "string" ? reason.reason : "unknown",
        exitCode: typeof reason.exit_code === "number" ? reason.exit_code : null,
      });
    };
    const result = await conn.call<{ channel: number }>(
      "terminal.attach",
      { terminal: this.local(address), cols: size.cols, rows: size.rows },
      { onData: (bytes) => handlers.onData(bytes), onClose: end },
    );
    channel = result.channel;
    const live = () => !ended && !detached;
    return {
      address,
      input: (data) => {
        if (live()) conn.send(channel, Kind.DATA, typeof data === "string" ? enc.encode(data) : data);
      },
      resize: ({ cols, rows }) => {
        if (live()) conn.send(channel, Kind.RESIZE, grid(cols, rows));
      },
      consumed: (bytes) => {
        if (live() && bytes > 0) conn.send(channel, Kind.CREDIT, u32(bytes));
      },
      detach: () => {
        if (ended || detached) return Promise.resolve();
        return new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            conn.dropStream(channel);
            end({ reason: "detached" });
          }, DETACH_TIMEOUT_MS);
          detached = () => {
            clearTimeout(timer);
            resolve();
          };
          conn.send(channel, Kind.CLOSE);
        });
      },
    };
  }

  close(): void {
    this.conn.close();
  }

  private local(terminal: string): string {
    const prefix = `${this.box}/`;
    return terminal.startsWith(prefix) ? terminal.slice(prefix.length) : terminal;
  }

  private info(t: HcTerminal): TerminalInfo {
    return {
      address: `${this.box}/${t.address}`,
      name: t.name ?? null,
      state: t.state === "finished" ? "finished" : "live",
      size: { cols: t.cols, rows: t.rows },
    };
  }
}
