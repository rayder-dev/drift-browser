export class Failure extends Error {
  constructor(
    readonly code: string,
    readonly detail: string | null = null,
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "Failure";
    this.detail = detail && detail.trim() !== "" ? clip(detail) : null;
  }

  static http(status: number, reason: string): Failure {
    return new Failure(`http_${status}`, `${status} ${reason}`.trim());
  }
  static html(contentType: string): Failure {
    return new Failure("html_response", contentType);
  }
  static network(detail: string): Failure {
    return new Failure("network", detail);
  }
  static stream(): Failure {
    return new Failure("stream");
  }
  static disk(detail: string): Failure {
    return new Failure("disk", detail);
  }
  static drm(detail: string): Failure {
    return new Failure("drm", detail);
  }
  static unsupported(detail: string): Failure {
    return new Failure("unsupported", detail);
  }
  static noStream(detail: string): Failure {
    return new Failure("no_stream", detail);
  }
  static toolMissing(tool: string, detail: string): Failure {
    return new Failure(`tool_missing_${tool}`, detail);
  }
  static toolFailed(tool: string, line: string): Failure {
    return new Failure(`tool_failed_${tool}`, line);
  }

  anotherMethodMayWork(): boolean {
    return (
      ["http_400", "http_401", "http_403", "http_404", "http_410", "http_429", "http_451", "html_response", "network"].includes(this.code) ||
      this.code.startsWith("http_5")
    );
  }

  isFinal(): boolean {
    return ["drm", "unsupported", "no_stream", "disk"].includes(this.code);
  }
}

const MAX_DETAIL = 300;

function clip(text: string): string {
  const line = text.split(/\s+/).filter(Boolean).join(" ");
  const chars = [...line];
  return chars.length <= MAX_DETAIL ? line : `${chars.slice(0, MAX_DETAIL).join("")}…`;
}
