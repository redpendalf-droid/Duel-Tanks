/**
 * Keyboard layer. It only translates held keys into intent; Game remains the
 * single owner of aim state and turn validation.
 */
export class PlayerController {
  constructor({ actions, isEnabled, canMove, isTyping }) {
    this.actions = actions;
    this.isEnabled = isEnabled;
    this.canMove = canMove;
    this.isTyping = isTyping;
    this.held = new Set();
    this.enabled = true;

    this.onKeyDown = (event) => {
      if (this.isTyping?.(event)) return;
      const code = event.code;
      // Let a focused button keep its native Enter/Space activation. Otherwise
      // restarting with Enter starts the battle and immediately fires the first
      // shell from the same keydown.
      if ((code === 'Space' || code === 'Enter') && event.target?.closest?.('button, a, [role="button"]')) {
        return;
      }
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(code)) {
        event.preventDefault();
      }
      if (event.repeat) return;
      this.held.add(code);
      if (!this.isEnabled?.()) return;
      if (code === 'ArrowLeft' || code === 'ArrowRight') {
        // Manoeuvre steps are the only arrow-key action; they are refused
        // outside the movement phase and while a step is still animating.
        if (this.canMove?.()) this.actions.moveStep(code === 'ArrowRight' ? 1 : -1);
      } else if (code === 'Space' || code === 'Enter') {
        this.actions.fire();
      } else if (code === 'Digit1') {
        this.actions.selectAmmo('standard');
      } else if (code === 'Digit2') {
        this.actions.selectAmmo('heavy');
      } else if (code === 'Digit3') {
        this.actions.selectAmmo('cluster');
      }
    };

    this.onKeyUp = (event) => {
      this.held.delete(event.code);
    };

    this.onBlur = () => this.held.clear();

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
  }

  update(dt) {
    if (!this.isEnabled?.()) {
      this.held.clear();
      return;
    }
    const elevationDirection = (this.held.has('KeyW') ? 1 : 0) - (this.held.has('KeyS') ? 1 : 0);
    const powerDirection = (this.held.has('KeyE') ? 1 : 0) - (this.held.has('KeyQ') ? 1 : 0);
    const azimuthDirection = (this.held.has('KeyD') ? 1 : 0) - (this.held.has('KeyA') ? 1 : 0);
    if (!elevationDirection && !powerDirection && !azimuthDirection) return;

    this.actions.adjust({
      elevation: elevationDirection * 13 * dt,
      power: powerDirection * 28 * dt,
      azimuth: azimuthDirection * 5.5 * dt,
    });
  }

  dispose() {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
  }
}
