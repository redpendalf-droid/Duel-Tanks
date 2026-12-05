/**
 * Tiny finite-state machine with guarded transitions. Game phases live here
 * so that no rendering or UI code needs to know the full state graph.
 */
export class StateMachine {
  constructor({ initial, transitions, onChange }) {
    this.state = initial;
    this.transitions = transitions;
    this.onChange = onChange;
    this.previous = null;
    this.timeInState = 0;
  }

  can(next) {
    if (next === this.state) return true;
    return Boolean(this.transitions[this.state]?.includes(next));
  }

  set(next, payload) {
    if (!this.can(next)) {
      console.warn(`[StateMachine] illegal transition ${this.state} -> ${next}`);
      return false;
    }
    if (next === this.state) return true;
    this.previous = this.state;
    this.state = next;
    this.timeInState = 0;
    this.onChange?.(next, this.previous, payload);
    return true;
  }

  is(...states) {
    return states.includes(this.state);
  }

  update(dt) {
    this.timeInState += dt;
  }
}
