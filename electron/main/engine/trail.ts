const MAX = 50;

export class Trail {
  private back: string[] = [];
  private forward: string[] = [];

  leave(current: string): void {
    this.back.push(current);
    if (this.back.length > MAX) this.back.shift();
    this.forward = [];
  }

  dropForward(): void {
    this.forward = [];
  }

  stepBack(current: string): string | null {
    const to = this.back.pop();
    if (to === undefined) return null;
    this.forward.push(current);
    return to;
  }

  stepForward(current: string): string | null {
    const to = this.forward.pop();
    if (to === undefined) return null;
    this.back.push(current);
    return to;
  }

  get canBack(): boolean {
    return this.back.length > 0;
  }

  get canForward(): boolean {
    return this.forward.length > 0;
  }
}
