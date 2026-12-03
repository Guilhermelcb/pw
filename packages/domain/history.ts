export class History<T> {
  private past: T[] = [];
  private future: T[] = [];
  constructor(private limit = 50) {}
  get canUndo() {
    return !!this.past.length;
  }
  get canRedo() {
    return !!this.future.length;
  }
  record(value: T) {
    this.past.push(value);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }
  undo(value: T) {
    if (!this.canUndo) return value;
    this.future.push(value);
    return this.past.pop()!;
  }
  redo(value: T) {
    if (!this.canRedo) return value;
    this.past.push(value);
    return this.future.pop()!;
  }
  clear() {
    this.past = [];
    this.future = [];
  }
}
